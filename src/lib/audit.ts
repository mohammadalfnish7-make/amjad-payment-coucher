import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { db } from "./db";
import { broadcast } from "./events";
import { failureMessage, isFailure, sendWhatsApp, whatsappSetup } from "./whatsapp";

// Append-only history of everything that happens to a voucher, from the moment
// Ameer prints it to the last Odoo call. Each entry carries the hash of the one
// before it, so an edited or deleted entry breaks the chain and is detectable.

export type AuditEntry = {
  id: number;
  at: string;
  voucher_id: number | null;
  run_id: string | null;      // groups the Odoo calls of one send
  actor: string;              // Ameer, Amjad, Developer, system, or the name typed at a failed sign-in
  kind: string;               // e.g. voucher.created, odoo.call, rejected
  summary: string;
  detail: string | null;      // JSON
  prev_hash: string;
  hash: string;
};

type Context = { voucherId?: number; runId?: string; actor?: string };
const g = globalThis as unknown as { __pvTrace?: AsyncLocalStorage<Context> };
/** Carries "which voucher, which run, who" through an Odoo send so every call is logged against it. */
export const trace = (g.__pvTrace ??= new AsyncLocalStorage<Context>());

const digest = (prev: string, e: Pick<AuditEntry, "at" | "voucher_id" | "run_id" | "actor" | "kind" | "summary" | "detail">) =>
  crypto.createHash("sha256")
    .update([prev, e.at, e.voucher_id ?? "", e.run_id ?? "", e.actor, e.kind, e.summary, e.detail ?? ""].join("|"))
    .digest("hex");

export function audit(entry: {
  kind: string; summary: string; actor?: string; voucherId?: number | null; runId?: string; detail?: unknown;
}) {
  try {
    const ctx = trace.getStore() ?? {};
    const row = {
      at: new Date().toISOString(),
      voucher_id: entry.voucherId ?? ctx.voucherId ?? null,
      run_id: entry.runId ?? ctx.runId ?? null,
      actor: entry.actor ?? ctx.actor ?? "system",
      kind: entry.kind,
      summary: entry.summary.slice(0, 500),
      detail: entry.detail === undefined ? null : JSON.stringify(entry.detail),
    };
    const conn = db();
    // node:sqlite is synchronous, so read-last-then-insert cannot interleave within this process.
    const prev = (conn.prepare("SELECT hash FROM audit ORDER BY id DESC LIMIT 1").get() as { hash: string } | undefined)?.hash ?? "";
    const info = conn.prepare(`INSERT INTO audit (at, voucher_id, run_id, actor, kind, summary, detail, prev_hash, hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(row.at, row.voucher_id, row.run_id, row.actor, row.kind, row.summary, row.detail, prev, digest(prev, row));
    broadcast("audit", { id: Number(info.lastInsertRowid), voucher_id: row.voucher_id });
    if (isFailure(row.kind)) void alertFailure(row);
  } catch (err) {
    // History must never break a payment step, but a failure to record is itself serious.
    console.error("AUDIT WRITE FAILED:", (err as Error).message, entry.kind, entry.summary);
  }
}

/** Every failure goes to WhatsApp; whether it was delivered is itself recorded. */
async function alertFailure(row: { kind: string; summary: string; voucher_id: number | null; actor: string; at: string }) {
  try {
    const setup = whatsappSetup();
    if (!setup.ready) {
      audit({ kind: "whatsapp.skipped", voucherId: row.voucher_id, summary: `Failure alert not sent, WhatsApp is not set up (missing ${setup.missing.join(", ")})` });
      return;
    }
    const text = failureMessage(row);
    if (!text) return; // the same failure was reported in the last 5 minutes
    const sent = await sendWhatsApp(text);
    for (const s of sent) {
      audit({
        kind: s.ok ? "whatsapp.sent" : "whatsapp.failed", voucherId: row.voucher_id,
        summary: s.ok ? `Failure alert sent to ${s.to}: ${row.kind}` : `Failure alert to ${s.to} was not delivered: ${s.error}`,
      });
    }
  } catch (err) {
    console.error("FAILURE ALERT NOT SENT:", (err as Error).message);
  }
}

export function listAudit(opts: { voucherId?: number; limit?: number } = {}) {
  const limit = Math.min(opts.limit ?? 500, 5000);
  return (opts.voucherId
    ? db().prepare("SELECT * FROM audit WHERE voucher_id = ? ORDER BY id ASC LIMIT ?").all(opts.voucherId, limit)
    : db().prepare("SELECT * FROM audit ORDER BY id DESC LIMIT ?").all(limit)) as AuditEntry[];
}

const reportedBreaks = new Set<number>();

/** Recomputes every hash. Returns the first entry that does not match, if any. */
export function verifyChain() {
  const rows = db().prepare("SELECT * FROM audit ORDER BY id ASC").all() as AuditEntry[];
  let prev = "";
  for (const r of rows) {
    if (r.prev_hash !== prev || r.hash !== digest(prev, r)) {
      if (!reportedBreaks.has(r.id)) {
        reportedBreaks.add(r.id);
        audit({ kind: "record.altered", summary: `History entry ${r.id} no longer matches its fingerprint: it was edited or an entry before it was removed` });
      }
      return { ok: false, entries: rows.length, brokenAt: r.id };
    }
    prev = r.hash;
  }
  return { ok: true, entries: rows.length, brokenAt: null as number | null };
}

/** Request details worth keeping with an entry. */
export function requestInfo(req: Request) {
  return {
    ip: (req.headers.get("x-forwarded-for") ?? "local").split(",")[0].trim(),
    browser: (req.headers.get("user-agent") ?? "").slice(0, 160),
  };
}
