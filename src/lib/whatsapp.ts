import { db } from "./db";
import type { VoucherRow } from "./types";

/**
 * WhatsApp failure alerts through Maytapi (https://maytapi.com).
 * Settings come only from the environment:
 *   MAYTAPI_PRODUCT_ID, MAYTAPI_PHONE_ID, MAYTAPI_TOKEN
 *   ALERT_WHATSAPP: who gets the alerts, international format, comma separated (e.g. 971567782022)
 *   APP_URL (optional): added to the message as a link to the history dashboard
 */

// MAYTAPI_API_URL is only for testing against a local fake server
const api = () => process.env.MAYTAPI_API_URL?.replace(/\/+$/, "") || "https://api.maytapi.com/api";

/** Reads a setting, ignoring spaces and wrapping quotes that hosting panels may keep. */
function env(name: string) {
  let v = (process.env[name] ?? "").trim();
  while (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1).trim();
  return v;
}

/** "+971 56 778 2022" or "00971567782022" becomes "971567782022"; anything else is dropped. */
function recipients() {
  return env("ALERT_WHATSAPP").split(/[,;\s]+/).map((raw) => {
    let d = raw.replace(/[-().]/g, "");
    if (d.startsWith("+")) d = d.slice(1); else if (d.startsWith("00")) d = d.slice(2);
    return /^[1-9]\d{7,14}$/.test(d) ? d : "";
  }).filter(Boolean);
}

export function whatsappSetup() {
  const missing = ["MAYTAPI_PRODUCT_ID", "MAYTAPI_PHONE_ID", "MAYTAPI_TOKEN"].filter((n) => !env(n));
  if (!recipients().length) missing.push("ALERT_WHATSAPP");
  return { ready: missing.length === 0, missing, recipients: recipients() };
}

export type Sent = { to: string; ok: boolean; error?: string };

export async function sendWhatsApp(text: string): Promise<Sent[]> {
  const setup = whatsappSetup();
  if (!setup.ready) throw new Error(`WhatsApp alerts are not set up. Missing: ${setup.missing.join(", ")}.`);
  const url = `${api()}/${env("MAYTAPI_PRODUCT_ID")}/${env("MAYTAPI_PHONE_ID")}/sendMessage`;
  return Promise.all(setup.recipients.map(async (to): Promise<Sent> => {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-maytapi-key": env("MAYTAPI_TOKEN") },
        body: JSON.stringify({ to_number: to, type: "text", message: text }),
        signal: AbortSignal.timeout(30_000),
      });
      const data = await res.json().catch(() => null) as { success?: boolean; message?: string } | null;
      if (!res.ok || data?.success === false) {
        return { to, ok: false, error: data?.message || `Maytapi answered ${res.status}` };
      }
      return { to, ok: true };
    } catch (err) {
      return { to, ok: false, error: (err as Error).message };
    }
  }));
}

// ---------- which history entries are failures worth a message ----------

const TITLES: Record<string, string> = {
  "odoo.run.failed": "Odoo send failed",
  "odoo.skipped": "Paid voucher was not sent to Odoo",
  "check.mismatch": "Odoo does not match the voucher",
  "check.failed": "Odoo check could not run",
  "voucher.stuck": "Voucher printed but not paid",
  "signin.blocked": "Sign-in blocked after repeated wrong codes",
  "record.altered": "The history record was altered",
  "system.error": "Server error",
};

export const isFailure = (kind: string) => kind in TITLES;

const g = globalThis as unknown as { __pvAlerted?: Map<string, number> };
const recent = (g.__pvAlerted ??= new Map<string, number>());

/** Builds the message for a failure, or null when the same one was sent in the last 5 minutes. */
export function failureMessage(e: { kind: string; summary: string; voucher_id: number | null; actor: string; at: string }) {
  const key = `${e.kind}|${e.voucher_id}|${e.summary}`;
  const last = recent.get(key) ?? 0;
  if (Date.now() - last < 5 * 60e3) return null;
  recent.set(key, Date.now());

  const lines = [`⚠️ Payment vouchers: ${TITLES[e.kind] ?? e.kind}`];
  const v = e.voucher_id
    ? db().prepare("SELECT * FROM vouchers WHERE id = ?").get(e.voucher_id) as VoucherRow | undefined
    : undefined;
  if (v) {
    lines.push(`PV-${String(v.id).padStart(4, "0")}: ${v.currency} ${v.amount.toFixed(2)} ${v.method === "Cheque" ? "by cheque" : "cash"} to ${v.paid_to}`);
    lines.push(`Invoice ${v.invoice_no}, mark ${v.mark}${v.group_ref ? `, #${v.group_ref}` : ""}`);
  }
  lines.push(`What happened: ${e.summary}`);
  if (e.actor && e.actor !== "system") lines.push(`By: ${e.actor}`);
  lines.push(`When: ${new Date(e.at).toLocaleString("en-GB", { timeZone: "Asia/Dubai", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })} (Dubai)`);
  const app = env("APP_URL").replace(/\/+$/, "");
  if (app) lines.push(`History: ${app}/developer`);
  return lines.join("\n");
}
