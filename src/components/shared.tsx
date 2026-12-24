"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Partner, Voucher } from "@/lib/types";

// ---------- small helpers ----------

export class ApiError extends Error {
  errors: Record<string, string>;
  constructor(message: string, errors: Record<string, string> = {}) { super(message); this.errors = errors; }
}

export async function api<T = unknown>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status === 401 && path !== "/api/login") {
    location.href = "/login";
    throw new ApiError("Sign in again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || "Request failed.", data.errors);
  return data as T;
}

export const money = (n: number) =>
  Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const voucherNo = (id: number) => "PV-" + String(id).padStart(4, "0");
export const dmy = (iso: string) => (iso ? iso.split("-").reverse().join("/") : "");
export const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
export const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dubai" });

export function amountInWords(amount: number, currency: string) {
  const ones = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven",
    "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
  const tens = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
  const under1000 = (n: number) => {
    const parts: string[] = [];
    if (n >= 100) { parts.push(ones[Math.floor(n / 100)] + " hundred"); n %= 100; }
    if (n >= 20) parts.push(tens[Math.floor(n / 10)] + (n % 10 ? "-" + ones[n % 10] : ""));
    else if (n > 0) parts.push(ones[n]);
    return parts.join(" ");
  };
  const spell = (n: number) => {
    if (n === 0) return "zero";
    return ([[1e6, "million"], [1e3, "thousand"], [1, ""]] as const).map(([size, name]) => {
      const chunk = Math.floor(n / size) % 1000;
      return chunk ? under1000(chunk) + (name ? " " + name : "") : "";
    }).filter(Boolean).join(" ");
  };
  const cents = Math.round(Number(amount || 0) * 100);
  if (!(cents > 0)) return "";
  const [major, minor] = currency === "USD" ? ["dollars", "cents"] : ["dirhams", "fils"];
  let out = `${spell(Math.floor(cents / 100))} ${major}`;
  if (cents % 100) out += ` and ${spell(cents % 100)} ${minor}`;
  return out.charAt(0).toUpperCase() + out.slice(1) + " only";
}

// ---------- the printed voucher, laid out like the Word template ----------

export type SheetData = Pick<Voucher, "date" | "amount" | "currency" | "paid_to" | "invoice_no" | "mark"> & {
  id?: number; version?: number; method?: "Cash" | "Cheque"; cheque_date?: string | null;
};

/** "cash" or "by cheque dated 24/12/2026", for sentences about a voucher. */
export const howPaid = (v: { method?: string; cheque_date?: string | null }) =>
  v.method === "Cheque" ? `by cheque${v.cheque_date ? ` dated ${dmy(v.cheque_date)}` : ""}` : "cash";

/** Voucher number as printed; edited vouchers carry their version so old paper copies are recognisable. */
export const printedNo = (v: { id?: number; version?: number }) =>
  v.id ? voucherNo(v.id) + ((v.version ?? 1) > 1 ? ` v${v.version}` : "") : "";

export function VoucherSheet({ v }: { v: SheetData }) {
  const amount = v.amount > 0 ? `${v.currency} ${money(v.amount)}` : "";
  return (
    <div className="sheet" aria-label="Voucher">
      <div className="sheet-inner">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="sheet-head" src="/letterhead.png" alt="Karam Al Oud Perfumes Co. LLC" />
        <div className="sheet-rule" />

        {/* Title with its number and date beside it, as one heading block */}
        <div className="sheet-top">
          <h2 className="sheet-title">Payment Voucher</h2>
          <table className="sheet-meta">
            <tbody>
              <tr><th>Voucher no.</th><td>{printedNo(v) || "\u00a0"}</td></tr>
              <tr><th>Date</th><td>{dmy(v.date) || "\u00a0"}</td></tr>
            </tbody>
          </table>
        </div>

        <table className="sheet-table">
          {/* label, invoice (widest), "Mark" label, mark */}
          <colgroup><col style={{ width: "23%" }} /><col style={{ width: "50%" }} /><col style={{ width: "10%" }} /><col style={{ width: "17%" }} /></colgroup>
          <tbody>
            <tr><th>Amount</th><td colSpan={3} className="amount">{amount || "\u00a0"}</td></tr>
            <tr><th>Amount in words</th><td colSpan={3}>{amountInWords(v.amount, v.currency) || "\u00a0"}</td></tr>
            {v.method === "Cheque" ? (
              <tr>
                <th>Payment method</th><td>Cheque</td>
                <th className="narrow">Date</th><td className="mark">{v.cheque_date ? dmy(v.cheque_date) : "\u00a0"}</td>
              </tr>
            ) : (
              <tr><th>Payment method</th><td colSpan={3}>Cash</td></tr>
            )}
            <tr><th>Paid to</th><td colSpan={3}>{v.paid_to || "\u00a0"}</td></tr>
            <tr><th>On account of</th><td colSpan={3} className="invoice">{v.invoice_no ? `Invoice ${v.invoice_no}` : "\u00a0"}</td></tr>
            <tr><th>Mark</th><td colSpan={3} className="mark">{v.mark || "\u00a0"}</td></tr>
          </tbody>
        </table>

        <div className="sheet-sign">
          <div className="sign-block authorized">
            <h3>Authorized by</h3>
            <div className="sign-space" />
            <div className="sign-caption">Signature</div>
          </div>
          <div className="sign-block received">
            <h3>Received by</h3>
            <div className="id-box">Receiver&apos;s ID copy</div>
            <div className="sign-pair">
              <div><div className="sign-space short" /><div className="sign-caption">Mobile no.</div></div>
              <div><div className="sign-space short" /><div className="sign-caption">Signature</div></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Shown wherever a voucher was edited after printing: which version, and what changed last. */
export function ChangeNote({ v }: { v: Voucher }) {
  if (v.version <= 1) return null;
  return (
    <div className="changed">
      <b>Version {v.version}, changed {v.edited_at ? clock(v.edited_at) : ""} by {v.edited_by}.</b>{" "}
      {v.changes.map((c) => `${c.field}: ${c.from} → ${c.to}`).join("; ")}.
      {v.status === "waiting" && " Pay against the newly printed voucher only."}
    </div>
  );
}

export function StatusChip({ v }: { v: Voucher }) {
  return v.status === "paid"
    ? <span className="chip paid">Paid {clock(v.paid_at!)}</span>
    : <span className="chip waiting">Waiting for Amjad</span>;
}

/** Where a paid voucher stands in Odoo, with links to the documents created so far. */
export function OdooLine({ v }: { v: Voucher }) {
  if (v.status !== "paid") return null;
  const o = v.odoo;
  const docs = ([
    [v.odoo_status === "posted" ? "Purchase order" : "Draft purchase order", o.po, o.links.po],
    [o.bill ? "Vendor bill" : "Draft vendor bill", o.bill, o.links.bill],
    ["Cash payment", o.payment, o.links.payment],
    ["Sales order", o.so, o.links.so],
    [o.invoice ? "Customer invoice" : "Draft customer invoice", o.invoice, o.links.invoice],
  ] as const).filter(([, , href]) => href);
  const labels: Record<string, string> = {
    running: "Sending to Odoo…",
    drafts: "In Odoo: draft purchase order, sales order confirmed, draft invoice with the photo",
    posted: "Confirmed, posted and paid in Odoo",
    failed: `Odoo stopped: ${v.odoo_error}`,
  };
  const label = labels[v.odoo_status ?? ""] ?? "Not sent to Odoo";
  return (
    <>
      <span className={`odoo ${v.odoo_status ?? "none"}`}>{label}</span>
      {docs.length > 0 && (
        <span className="docs">
          <span className="docs-label">Open in Odoo to check:</span>
          {docs.map(([what, name, href]) => (
            <a key={what} className="btn quiet" href={href!} target="_blank" rel="noopener"
              title={`Opens ${what.toLowerCase()} in Odoo in a new tab`}>
              {what}{name ? ` ${name}` : ""}
            </a>
          ))}
        </span>
      )}
    </>
  );
}

// ---------- page chrome ----------

export function TopBar({ name, live }: { name: string; live: boolean }) {
  return (
    <header className="bar">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/karam-alarab-logo.svg" alt="Karam Al Arab" />
      <h1>Payment vouchers</h1>
      <span id="live" data-state={live ? "on" : "off"} title={live ? "Live" : "Reconnecting"} />
      <span className="who">{name}</span>
      <button className="linkish" onClick={async () => { await api("/api/logout", {}); location.href = "/login"; }}>
        Sign out
      </button>
    </header>
  );
}

export function useToast() {
  const [message, setMessage] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const toast = useCallback((text: string) => {
    setMessage(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(""), 4500);
  }, []);
  const node = <div id="toast" role="status" className={message ? "show" : ""}>{message}</div>;
  return { toast, node };
}

/**
 * Keeps the voucher list in step with the server. Reloads whenever the live
 * connection (re)opens, so nothing is missed while offline.
 */
export function useVouchers(onEvent: (type: "waiting" | "paid" | "odoo" | "audit" | "edited", v: Voucher) => void) {
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [live, setLive] = useState(false);
  const handler = useRef(onEvent);
  useEffect(() => { handler.current = onEvent; });

  const reload = useCallback(async () => {
    try { setVouchers((await api<{ vouchers: Voucher[] }>("/api/vouchers")).vouchers); } catch { /* shown as offline */ }
  }, []);

  useEffect(() => {
    const source = new EventSource("/api/events");
    source.onopen = () => { setLive(true); void reload(); };
    source.onerror = () => setLive(false);
    source.addEventListener("audit", () => handler.current("audit", null as unknown as Voucher));
    for (const type of ["waiting", "paid", "odoo", "edited"] as const) {
      source.addEventListener(type, (e) => {
        handler.current(type, JSON.parse((e as MessageEvent).data));
        void reload();
      });
    }
    return () => source.close();
  }, [reload]);

  return { vouchers, live, reload };
}

// ---------- searchable drop-down over Odoo suppliers or customers ----------

/** Bold the part of the name that matches what was typed. */
function Marked({ text, find }: { text: string; find: string }) {
  const at = find ? text.toLowerCase().indexOf(find.toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + find.length)}</mark>{text.slice(at + find.length)}</>;
}

/**
 * Opens on focus with the most-used entries, narrows as the user types, shows
 * five rows and scrolls for the rest. Arrow keys move, Enter chooses, Esc closes.
 */
export function PartnerPicker(props: {
  kind: "supplier" | "customer";
  value: string;
  picked: boolean;                       // true once an Odoo entry is chosen
  placeholder: string;
  onType: (text: string) => void;        // typing clears any earlier choice
  onPick: (partner: Partner) => void;
}) {
  const { kind, value, picked, placeholder, onType, onPick } = props;
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<Partner[]>([]);
  const [active, setActive] = useState(0);
  const [note, setNote] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const seq = useRef(0);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  function search(text: string, wait = 200) {
    clearTimeout(timer.current);
    setOpen(true);
    setNote(found.length ? "" : "Searching Odoo…");
    timer.current = setTimeout(async () => {
      const mine = ++seq.current;
      try {
        const { partners } = await api<{ partners: Partner[] }>(
          `/api/partners?kind=${kind}&q=${encodeURIComponent(text.trim())}`);
        if (mine !== seq.current) return;
        setFound(partners);
        setActive(0);
        setNote(partners.length ? "" : `No ${kind} in Odoo matches "${text.trim()}".`);
      } catch (err) {
        if (mine !== seq.current) return;
        setFound([]);
        setNote((err as Error).message);
      }
    }, wait);
  }

  function choose(p: Partner) {
    setOpen(false);
    onPick(p);
  }

  function keys(e: React.KeyboardEvent) {
    if (e.key === "Escape") { setOpen(false); return; }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) { search(value, 0); return; }
      const next = Math.max(0, Math.min(found.length - 1, active + (e.key === "ArrowDown" ? 1 : -1)));
      setActive(next);
      list.current?.children[next]?.scrollIntoView({ block: "nearest" });
    }
    if (e.key === "Enter" && open && found[active]) {
      e.preventDefault(); // choose the row, do not submit the form
      choose(found[active]);
    }
  }

  return (
    <div className={`combo${picked ? " picked" : ""}`}>
      <input
        ref={input} value={value} placeholder={placeholder} maxLength={120} autoComplete="off"
        role="combobox" aria-expanded={open} aria-autocomplete="list"
        onFocus={() => { if (!picked) search(value, 0); }}
        onClick={() => { if (!picked && !open) search(value, 0); }}
        onChange={(e) => { onType(e.target.value); search(e.target.value); }}
        onBlur={() => setOpen(false)}
        onKeyDown={keys}
      />
      {value && (
        <button type="button" className="clear" aria-label="Clear" title="Clear"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { onType(""); search("", 0); input.current?.focus(); }}>×</button>
      )}
      {open && (
        // mousedown is cancelled so the input keeps focus until the click lands
        <div className="picks" onMouseDown={(e) => e.preventDefault()}>
          <div className="rows" role="listbox" ref={list}>
            {found.map((p, i) => (
              <button type="button" role="option" aria-selected={i === active} key={p.id}
                className={i === active ? "on" : ""} onMouseEnter={() => setActive(i)} onClick={() => choose(p)}>
                <span><Marked text={p.name} find={value.trim()} /></span>
                <small>{p.place}</small>
              </button>
            ))}
          </div>
          {note && <p>{note}</p>}
          {found.length > 5 && <p className="more">{found.length === 30 ? "First 30 shown" : `${found.length} found`}. Scroll, or type to narrow.</p>}
        </div>
      )}
    </div>
  );
}
