import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { audit, trace } from "./audit";
import { config } from "./config";
import { db, photoDir } from "./db";
import { broadcast } from "./events";
import * as odoo from "./odoo";
import type { Change, OdooState, Voucher, VoucherInput, VoucherRow } from "./types";

// ---------- queries ----------

export const getRow = (id: number) =>
  db().prepare("SELECT * FROM vouchers WHERE id = ?").get(id) as VoucherRow | undefined;

export const listRows = () =>
  db().prepare("SELECT * FROM vouchers ORDER BY (status = 'waiting') DESC, id DESC LIMIT 200").all() as VoucherRow[];

export function insertVoucher(v: VoucherInput, createdBy: string) {
  const info = db().prepare(`INSERT INTO vouchers
    (date, amount, currency, method, paid_to, invoice_no, mark, status, created_by, created_at,
     vendor_id, customer_id, customer_name, cheque_date)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?, ?)`)
    .run(v.date, v.amount, v.currency, v.method, v.paid_to, v.invoice_no, v.mark, createdBy,
      new Date().toISOString(), v.vendor_id, v.customer_id, v.customer_name, v.cheque_date);
  return getRow(Number(info.lastInsertRowid))!;
}

export function markPaid(row: VoucherRow, groupRef: string, counter: string, photo: Buffer) {
  fs.writeFileSync(path.join(photoDir(), `${row.id}.jpg`), photo);
  db().prepare("UPDATE vouchers SET status = 'paid', paid_at = ?, group_ref = ? WHERE id = ? AND status = 'waiting'")
    .run(new Date().toISOString(), groupRef, row.id);
  db().prepare(`INSERT INTO counters (mark, last) VALUES (?, ?)
    ON CONFLICT(mark) DO UPDATE SET last = excluded.last`).run(row.mark, counter);
  return getRow(row.id)!;
}

// ---------- editing (only before the cash is handed over) ----------

const LABELS: [keyof VoucherInput, string][] = [
  ["paid_to", "Paid to"], ["customer_name", "Customer"], ["amount", "Amount"], ["currency", "Currency"],
  ["method", "Payment method"], ["cheque_date", "Cheque date"],
  ["invoice_no", "Invoice number"], ["mark", "Mark"], ["date", "Date"],
];
const shown = (field: keyof VoucherInput, value: unknown) =>
  field === "amount" ? Number(value).toFixed(2) : String(value ?? "") || "none";

/** What an edit would change, in words Amjad can read. */
export function diffVoucher(row: VoucherRow, v: VoucherInput): Change[] {
  const changes: Change[] = [];
  for (const [field, label] of LABELS) {
    const from = shown(field, row[field]); const to = shown(field, v[field]);
    if (from !== to) changes.push({ field: label, from, to });
  }
  // Same name but a different Odoo record is still a change.
  if (row.customer_id !== v.customer_id && !changes.some((c) => c.field === "Customer")) {
    changes.push({ field: "Customer (Odoo record)", from: String(row.customer_id), to: String(v.customer_id) });
  }
  if ((row.vendor_id ?? null) !== (v.vendor_id ?? null) && !changes.some((c) => c.field === "Paid to")) {
    changes.push({ field: "Supplier (Odoo record)", from: String(row.vendor_id ?? "new"), to: String(v.vendor_id ?? "new") });
  }
  return changes;
}

/** Saves the edit as the next version. Returns null if someone else changed or paid it first. */
export function updateVoucher(row: VoucherRow, v: VoucherInput, changes: Change[], by: string) {
  const info = db().prepare(`UPDATE vouchers SET date = ?, amount = ?, currency = ?, method = ?, cheque_date = ?, paid_to = ?, invoice_no = ?, mark = ?,
      vendor_id = ?, customer_id = ?, customer_name = ?,
      version = version + 1, edited_at = ?, edited_by = ?, last_change = ?
    WHERE id = ? AND status = 'waiting' AND version = ?`)
    .run(v.date, v.amount, v.currency, v.method, v.cheque_date, v.paid_to, v.invoice_no, v.mark, v.vendor_id, v.customer_id, v.customer_name,
      new Date().toISOString(), by, JSON.stringify(changes), row.id, row.version);
  return info.changes ? getRow(row.id)! : null;
}

// ---------- group reference: mark digits + counter ----------

export const markDigits = (mark: string) => mark.replace(/\D/g, "");

/** Next reference for a mark, or only the mark digits when no counter is known yet. */
function suggestRef(mark: string) {
  const prefix = markDigits(mark);
  const last = (db().prepare("SELECT last FROM counters WHERE mark = ?").get(mark) as { last: string } | undefined)?.last;
  if (!last) return { prefix, ref: "" };
  return { prefix, ref: prefix + String(BigInt(last) + 1n).padStart(last.length, "0") };
}

/** What the browser sees: the row plus Odoo progress. */
export function present(row: VoucherRow): Voucher {
  const { odoo_state, last_change, ...rest } = row;
  const state = JSON.parse(odoo_state || "{}") as OdooState;
  const v: Voucher = {
    ...rest,
    changes: JSON.parse(last_change || "[]") as Change[],
    odoo: {
      po: state.po_name, bill: state.bill_name, payment: state.payment_name,
      so: state.so_name, invoice: state.inv_name,
      links: odoo.links(state),
    },
  };
  if (v.status === "waiting") v.suggest = suggestRef(v.mark);
  return v;
}

// ---------- validation ----------

export function cleanVoucher(input: Record<string, unknown>) {
  const text = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const id = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : null);
  const v: VoucherInput = {
    date: text(input.date, 10),
    amount: Math.round(Number(input.amount) * 100) / 100,
    currency: text(input.currency, 3).toUpperCase() as VoucherInput["currency"],
    method: (text(input.method, 10) || "Cash") as VoucherInput["method"],
    cheque_date: text(input.cheque_date, 10) || null,
    paid_to: text(input.paid_to, 120),
    invoice_no: text(input.invoice_no, 60),
    mark: text(input.mark, 20).toUpperCase(),
    vendor_id: id(input.vendor_id),
    customer_id: id(input.customer_id),
    customer_name: text(input.customer_name, 120),
  };
  const errors: Record<string, string> = {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date) || Number.isNaN(Date.parse(v.date))) errors.date = "Choose the voucher date.";
  if (!(v.amount > 0) || v.amount > 99_999_999) errors.amount = "Enter the amount to pay.";
  if (!["AED", "USD"].includes(v.currency)) errors.currency = "Choose AED or USD.";
  if (!["Cash", "Cheque"].includes(v.method)) errors.method = "Choose Cash or Cheque.";
  if (v.method === "Cheque") {
    if (!v.cheque_date || !/^\d{4}-\d{2}-\d{2}$/.test(v.cheque_date) || Number.isNaN(Date.parse(v.cheque_date))) {
      errors.cheque_date = "Enter the date written on the cheque.";
    }
  } else v.cheque_date = null; // a cash voucher never carries a cheque date
  if (!v.paid_to) errors.paid_to = "Enter the supplier name.";
  if (!v.invoice_no) errors.invoice_no = "Enter the supplier invoice number.";
  if (!/^[A-Z0-9][A-Z0-9 -]{1,19}$/.test(v.mark)) errors.mark = "Enter the customer mark, like TL4455.";
  if (!v.customer_id || !v.customer_name) errors.customer = "Choose the customer from the Odoo list.";
  return { v, errors };
}

// ---------- sending to Odoo (background, one run per voucher) ----------

const g = globalThis as unknown as { __pvRunning?: Set<number> };
const running = (g.__pvRunning ??= new Set<number>());

export const isRunning = (id: number) => running.has(id);

export function runOdoo(id: number, opts: { post: boolean; actor: string; reason: string }) {
  const runId = crypto.randomUUID().slice(0, 8);
  return trace.run({ voucherId: id, runId, actor: "system" }, () => runTraced(id, opts));
}

async function runTraced(id: number, opts: { post: boolean; actor: string; reason: string }) {
  if (running.has(id)) return;
  running.add(id);
  const row = getRow(id)!;
  const state = JSON.parse(row.odoo_state || "{}") as OdooState;
  const willPost = opts.post || config().autoPost;
  audit({
    kind: "odoo.run.start", actor: opts.actor,
    summary: `Send to Odoo started (${opts.reason}); ${willPost ? "will confirm, post and pay" : "draft purchase order, confirmed sales order, draft invoice"}`,
    detail: { reason: opts.reason, post: willPost, auto_post_setting: config().autoPost, already_created: state },
  });
  const save = (status: VoucherRow["odoo_status"] = "running", error: string | null = null) => {
    db().prepare("UPDATE vouchers SET odoo_status = ?, odoo_state = ?, odoo_error = ? WHERE id = ?")
      .run(status, JSON.stringify(state), error, id);
    broadcast("odoo", present(getRow(id)!));
  };
  try {
    save();
    const photo = fs.readFileSync(path.join(photoDir(), `${id}.jpg`));
    await odoo.createDrafts(row, photo, state, () => save());
    if (willPost) {
      await odoo.postAndPay(row, photo, state, () => save());
      save("posted");
    } else save("drafts");
    audit({
      kind: "odoo.run.end",
      summary: willPost ? "Confirmed, posted and paid in Odoo" : "Draft purchase order created; quotation confirmed into a sales order with a draft invoice and the voucher photo",
      detail: { documents: state },
    });
  } catch (err) {
    console.error(`Odoo run for voucher ${id} failed:`, (err as Error).message);
    save("failed", (err as Error).message);
    audit({ kind: "odoo.run.failed", summary: (err as Error).message, detail: { documents_so_far: state } });
  } finally {
    running.delete(id);
  }
}
