"use client";

import { useEffect, useRef, useState } from "react";
import type { Partner, Voucher } from "@/lib/types";
import {
  ApiError, ChangeNote, OdooLine, PartnerPicker, StatusChip, TopBar, VoucherSheet, api, dmy, money, todayIso,
  useToast, useVouchers, voucherNo, type SheetData,
} from "./shared";

const blank = () => ({
  paid_to: "", customer: "", amount: "", currency: "AED" as "AED" | "USD",
  invoice_no: "", mark: "", date: todayIso(),
  method: "Cash" as "Cash" | "Cheque", cheque_date: "",
});

export function AmeerDesk({ name }: { name: string }) {
  const { toast, node: toastNode } = useToast();
  const { vouchers, live, reload } = useVouchers((type, v) => {
    if (type === "paid") {
      toast(`Amjad paid ${voucherNo(v.id)}.`);
      if (editingRef.current?.id === v.id) stopEditing("It was paid while you were editing, so it can no longer be changed.");
    }
  });

  const [form, setForm] = useState(blank);
  const [vendor, setVendor] = useState<Partner | null>(null);     // null = new supplier
  const [customer, setCustomer] = useState<Partner | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [printing, setPrinting] = useState<SheetData | null>(null); // a saved voucher on its way to the printer
  const [editing, setEditing] = useState<Voucher | null>(null);     // the unpaid voucher being corrected
  const [viewing, setViewing] = useState<Voucher | null>(null);
  const editingRef = useRef(editing);
  useEffect(() => { editingRef.current = editing; });
  const [find, setFind] = useState("");
  const [show, setShow] = useState<"all" | "waiting" | "paid">("all");

  const set = (patch: Partial<ReturnType<typeof blank>>) => setForm((f) => ({ ...f, ...patch }));
  const draft: SheetData = {
    date: form.date, amount: Number(form.amount.replace(/,/g, "")), currency: form.currency,
    paid_to: form.paid_to.trim(), invoice_no: form.invoice_no.trim(), mark: form.mark.trim().toUpperCase(),
    method: form.method, cheque_date: form.method === "Cheque" ? form.cheque_date : null,
  };

  // Print once the saved voucher (with its number) is on the sheet, then go back to the form.
  useEffect(() => {
    if (!printing) return;
    window.print();
    setPrinting(null);
  }, [printing]);

  function startEditing(v: Voucher) {
    setEditing(v); setErrors({}); setNote("");
    setForm({
      paid_to: v.paid_to, customer: v.customer_name ?? "", amount: String(v.amount), currency: v.currency,
      invoice_no: v.invoice_no, mark: v.mark, date: v.date,
      method: v.method, cheque_date: v.cheque_date ?? "",
    });
    setVendor(v.vendor_id ? { id: v.vendor_id, name: v.paid_to, place: "" } : null);
    setCustomer(v.customer_id ? { id: v.customer_id, name: v.customer_name ?? "", place: "" } : null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function stopEditing(message?: string) {
    setEditing(null); setForm(blank()); setVendor(null); setCustomer(null); setErrors({}); setNote("");
    if (message) toast(message);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setNote(""); setBusy(true);
    try {
      const values = {
        ...draft, vendor_id: vendor?.id ?? null,
        customer_id: customer?.id ?? null, customer_name: customer?.name ?? "",
      };
      if (editing) {
        const { voucher, changed } = await api<{ voucher: Voucher; changed: boolean }>(
          `/api/vouchers/${editing.id}/edit`, { ...values, version: editing.version });
        if (!changed) { stopEditing("Nothing was changed."); return; }
        stopEditing(`${voucherNo(voucher.id)} updated to version ${voucher.version}. Amjad was told what changed.`);
        void reload();
        setPrinting(voucher);
        return;
      }
      const { voucher } = await api<{ voucher: Voucher }>("/api/vouchers", values);
      setErrors({});
      toast(`${voucherNo(voucher.id)} sent to Amjad.`);
      setForm(blank()); setVendor(null); setCustomer(null);
      void reload();
      setPrinting(voucher);
    } catch (err) {
      setErrors(err instanceof ApiError ? err.errors : {});
      setNote((err as Error).message);
    } finally { setBusy(false); }
  }

  const needle = find.trim().toLowerCase();
  const listed = vouchers.filter((v) =>
    (show === "all" || v.status === show) &&
    (!needle || [voucherNo(v.id), v.paid_to, v.invoice_no, v.mark, v.customer_name ?? "", String(v.amount), v.group_ref ?? ""]
      .some((t) => t.toLowerCase().includes(needle))));

  const field = (name: string) => `field${errors[name] ? " bad" : ""}`;
  const vendorHint = vendor ? "From Odoo"
    : form.paid_to.trim().length > 1 ? "Not chosen from Odoo. It will be added as a new supplier." : "";

  return (
    <>
      <TopBar name={name} live={live} />

      <main className="desk">
        <section>
          <h2>{editing ? `Edit ${voucherNo(editing.id)}` : "New voucher"}</h2>
          <p className="lede">
            {editing
              ? "Correct what is wrong, then print it again. Amjad is told exactly what changed, and the old paper copy must be thrown away."
              : "Fill it from the supplier invoice. Printing sends it to Amjad for payment."}
          </p>
          {editing && (
            <div className="editing-bar">
              <span>Editing version {editing.version}. Saving makes version {editing.version + 1}.</span>
              <button type="button" className="btn quiet" onClick={() => stopEditing()}>Cancel editing</button>
            </div>
          )}
          <form onSubmit={submit} noValidate>
            <label className={field("paid_to")}><span>Paid to (supplier)</span>
              <PartnerPicker kind="supplier" value={form.paid_to} picked={!!vendor} placeholder="Search Odoo suppliers"
                onType={(text) => { set({ paid_to: text }); setVendor(null); }}
                onPick={(p) => { set({ paid_to: p.name }); setVendor(p); }} />
              <em className="hint">{vendorHint}</em><small>{errors.paid_to}</small>
            </label>
            <label className={field("customer")}><span>Customer</span>
              <PartnerPicker kind="customer" value={form.customer} picked={!!customer} placeholder="Type a mark or name, e.g. TL4455"
                onType={(text) => { set({ customer: text, ...(customer ? { mark: "" } : {}) }); setCustomer(null); }}
                onPick={(p) => {
                  const mark = /^[A-Za-z]{1,4}\s?\d{2,6}/.exec(p.name)?.[0].replace(/\s/g, "").toUpperCase();
                  set({ customer: p.name, ...(mark ? { mark } : {}) });
                  setCustomer(p);
                }} />
              <small>{errors.customer}</small>
            </label>
            <div className="pair">
              <label className={field("amount")}><span>Amount</span>
                <input value={form.amount} onChange={(e) => set({ amount: e.target.value })}
                  inputMode="decimal" autoComplete="off" placeholder="0.00" />
                <small>{errors.amount}</small>
              </label>
              <label className={field("currency")}><span>Currency</span>
                <select value={form.currency} onChange={(e) => set({ currency: e.target.value as "AED" | "USD" })}>
                  <option>AED</option><option>USD</option>
                </select>
                <small>{errors.currency}</small>
              </label>
            </div>
            <div className="pair">
              <label className={field("invoice_no")}><span>Supplier invoice number</span>
                <input value={form.invoice_no} onChange={(e) => set({ invoice_no: e.target.value })} maxLength={60} autoComplete="off" />
                <small>{errors.invoice_no}</small>
              </label>
              <label className={field("mark")}><span>Mark</span>
                <input value={form.mark} onChange={(e) => set({ mark: e.target.value.toUpperCase() })}
                  maxLength={20} autoComplete="off" placeholder="TL4455" />
                <small>{errors.mark}</small>
              </label>
            </div>
            <div className="pair">
              <label className={field("date")}><span>Date</span>
                <input type="date" value={form.date} onChange={(e) => set({ date: e.target.value })} />
                <small>{errors.date}</small>
              </label>
              <label className={field("method")}><span>Method</span>
                <select value={form.method} onChange={(e) => set({ method: e.target.value as "Cash" | "Cheque" })}>
                  <option>Cash</option><option>Cheque</option>
                </select>
                <small>{errors.method}</small>
              </label>
            </div>
            {form.method === "Cheque" && (
              <label className={field("cheque_date")}><span>Cheque date</span>
                <input type="date" value={form.cheque_date} onChange={(e) => set({ cheque_date: e.target.value })} />
                <em className="hint">The date written on the cheque. It is printed on the voucher.</em>
                <small>{errors.cheque_date}</small>
              </label>
            )}
            <p className="formnote" role="alert">{note}</p>
            <button className="btn" disabled={busy}>{editing ? "Save changes and print again" : "Print and send to Amjad"}</button>
          </form>
        </section>

        <div className={`stage${viewing && !printing ? " noprint" : ""}`}>
          <VoucherSheet v={printing ?? (editing ? { ...draft, id: editing.id, version: editing.version + 1 } : draft)} />
        </div>
      </main>

      <section className="log">
        <div className="loghead">
          <h2>Vouchers</h2>
          {vouchers.length > 0 && (
            <div className="filters">
              <input type="search" value={find} onChange={(e) => setFind(e.target.value)}
                placeholder="Search by supplier, mark, invoice or number" aria-label="Search vouchers" />
              <select value={show} onChange={(e) => setShow(e.target.value as typeof show)} aria-label="Status">
                <option value="all">All</option><option value="waiting">Waiting for Amjad</option><option value="paid">Paid</option>
              </select>
            </div>
          )}
        </div>
        {vouchers.length === 0 ? (
          <p className="empty">No vouchers yet. The first one you print appears here.</p>
        ) : listed.length === 0 ? (
          <p className="empty">No voucher matches that search.</p>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr><th>No.</th><th>Date</th><th>Paid to</th><th>Invoice</th><th>Mark</th>
                  <th className="num">Amount</th><th>Status</th><th /></tr>
              </thead>
              <tbody>
                {listed.map((v) => (
                  <tr key={v.id}>
                    <td>{voucherNo(v.id)}{v.version > 1 && <span className="vtag" title={`Edited ${v.version - 1} time(s)`}>v{v.version}</span>}</td>
                    <td>{dmy(v.date)}</td><td>{v.paid_to}</td>
                    <td>{v.invoice_no}</td><td title={v.customer_name ?? ""}>{v.mark}</td>
                    <td className="num">{v.currency} {money(v.amount)}</td>
                    <td><StatusChip v={v} /></td>
                    <td>
                      <div className="rowacts">
                        <button className="btn quiet" onClick={() => setViewing(v)}>View</button>
                        {v.status === "waiting" && <button className="btn quiet" onClick={() => startEditing(v)}>Edit</button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {viewing && !printing && (
        <div className="modal" onClick={(e) => { if (e.target === e.currentTarget) setViewing(null); }}>
          <div>
            <VoucherSheet v={viewing} />
            <div className="viewinfo">
              <StatusChip v={viewing} /> <ChangeNote v={viewing} />
              <div className="row odooline"><OdooLine v={viewing} /></div>
            </div>
            <div className="acts">
              <button className="btn quiet" onClick={() => setViewing(null)}>Close</button>
              {viewing.status === "waiting" && (
                <button className="btn quiet" onClick={() => { const v = viewing; setViewing(null); startEditing(v); }}>Edit</button>
              )}
              <button className="btn" onClick={() => { void api(`/api/vouchers/${viewing.id}/printed`, {}); window.print(); }}>Print again</button>
            </div>
          </div>
        </div>
      )}

      {toastNode}
    </>
  );
}
