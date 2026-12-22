// Odoo 19 JSON-2 client and the voucher posting sequence.
//
// One paid voucher becomes, in order:
//   purchase order -> vendor bill (+ voucher photo) -> [post, cash payment]
//   sales order    -> customer invoice (+ voucher photo) -> [post]
// The steps in brackets only run in the "post" phase. Every step records the
// Odoo id it produced in `state`, so a retry continues instead of duplicating.

import { audit, trace } from "./audit";
import type { OdooState, Partner, VoucherRow } from "./types";

const URL_ = () => (process.env.ODOO_URL || '').replace(/\/+$/, '');
const DB = () => process.env.ODOO_DB || '';
const KEY = () => process.env.ODOO_API_KEY || '';

type Save = () => void;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

// Fixed records in the Karam Al Arab database (read from Odoo on 2026-12-22).
const IDS = {
  product: 351,                         // "Invoice Confirmation"
  purchaseTax: 24,                      // 0% Exempt (purchase)
  saleTax: 12,                          // 0% Exempt (sale)
  currency: { AED: 128, USD: 1 },
  pricelist: { AED: 1, USD: 2 },        // Default AED / Default USD
  cashJournal: { AED: 18, USD: 29 },    // Cash UAE / Cash - UAE - USD
} as const;

export const configured = () => Boolean(URL_() && DB() && KEY());

/** What was sent, without the photo bytes. */
function redact(body: object) {
  return JSON.parse(JSON.stringify(body, (key, value) =>
    key === 'datas' && typeof value === 'string' ? `[photo, ${value.length} base64 characters]` : value));
}

async function call<T = any>(model: string, method: string, body: object = {}): Promise<T> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const started = Date.now();
  const traced = Boolean(trace.getStore()?.runId); // only calls that belong to a voucher send are logged
  try {
    const result = await rawCall<T>(model, method, body);
    if (traced) {
      audit({
        kind: 'odoo.call', summary: `${model}.${method} ok`,
        detail: { model, method, sent: redact(body), ms: Date.now() - started, returned: JSON.stringify(result ?? null).slice(0, 1500) },
      });
    }
    return result;
  } catch (err) {
    if (traced) {
      audit({
        kind: 'odoo.error', summary: `${model}.${method} failed: ${(err as Error).message}`.slice(0, 400),
        detail: { model, method, sent: redact(body), ms: Date.now() - started, error: (err as Error).message },
      });
    }
    throw err;
  }
}

async function rawCall<T>(model: string, method: string, body: object): Promise<T> {
  if (!configured()) throw new Error('Odoo is not set up. Add ODOO_URL, ODOO_DB and ODOO_API_KEY to .env.');
  let res: Response;
  try {
    res = await fetch(`${URL_()}/json/2/${model}/${method}`, {
      method: 'POST',
      headers: { Authorization: `bearer ${KEY()}`, 'X-Odoo-Database': DB(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (err) {
    const e = err as Error;
    throw new Error(`Odoo could not be reached (${e.name === 'TimeoutError' ? 'timed out' : e.message}).`);
  }
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* non-JSON error page */ }
  if (!res.ok) {
    if (res.status === 401) throw new Error('Odoo rejected the API key. Create a new one and update ODOO_API_KEY.');
    throw new Error(`Odoo: ${data?.message || data?.error || text.slice(0, 200)}`);
  }
  return data;
}

const read = async (model: string, id: number, fields: string[]): Promise<Row> =>
  (await call<Row[]>(model, 'read', { ids: [id], fields }))[0];

// ---------- lookups for Ameer's form ----------

export async function searchPartners(kind: 'supplier' | 'customer', text: string): Promise<Partner[]> {
  const rank = kind === 'supplier' ? 'supplier_rank' : 'customer_rank';
  const rows = await call<Row[]>('res.partner', 'search_read', {
    domain: text ? [[rank, '>', 0], ['name', 'ilike', text]] : [[rank, '>', 0]],
    fields: ['name', 'city', 'country_id'],
    limit: 30,
    order: `${rank} desc`,
  });
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    place: [p.city, p.country_id?.[1]].filter(Boolean).join(', '),
  }));
}

// ---------- reference texts ----------

function refs(v: VoucherRow) {
  const base = `Inv Ref: ${v.invoice_no} - Mark: ${v.mark}`;
  return {
    base,                                                        // PO vendor reference, bill reference, note line
    memo: `${base} #${v.group_ref}`,                             // cash payment memo
    sale: `${v.paid_to} Inv Ref: ${v.invoice_no} #${v.group_ref}`, // SO customer reference and note line
  };
}

async function attachPhoto(moveId: number, v: VoucherRow, photo: Buffer): Promise<number> {
  const [id] = await call('ir.attachment', 'create', {
    vals_list: [{
      name: `Payment voucher PV-${String(v.id).padStart(4, '0')}.jpg`,
      type: 'binary',
      datas: photo.toString('base64'),
      mimetype: 'image/jpeg',
      res_model: 'account.move',
      res_id: moveId,
    }],
  });
  // Shows the photo beside the bill/invoice, as when uploaded by hand. Not essential.
  await call('account.move', 'write', { ids: [moveId], vals: { message_main_attachment_id: id } }).catch(() => {});
  return id;
}

// ---------- phase 1: orders and draft bill/invoice ----------

export async function createDrafts(v: VoucherRow, photo: Buffer, state: OdooState, save: Save) {
  const r = refs(v);
  const lines = (note: string, qtyField: string, tax: number) => [
    [0, 0, { product_id: IDS.product, [qtyField]: 1, price_unit: v.amount, tax_ids: [[6, 0, [tax]]] }],
    [0, 0, { display_type: 'line_note', name: note, [qtyField]: 0 }],
  ];

  if (!state.vendor_id) {
    let id: number | null | undefined = v.vendor_id;
    if (!id) {
      const same = await call<Row[]>('res.partner', 'search_read', {
        domain: [['name', '=ilike', v.paid_to]], fields: ['name'], limit: 1,
      });
      id = same[0]?.id;
    }
    if (!id) {
      [id] = await call('res.partner', 'create', {
        vals_list: [{ name: v.paid_to, is_company: true, supplier_rank: 1 }],
      });
      state.vendor_created = true;
    }
    state.vendor_id = id as number;
    save();
  }

  if (!state.po_id) {
    const dup = await call<Row[]>('purchase.order', 'search_read', {
      domain: [['partner_id', '=', state.vendor_id], ['partner_ref', '=', r.base], ['state', '!=', 'cancel']],
      fields: ['name'], limit: 1,
    });
    if (dup.length) {
      throw new Error(`Odoo already has purchase order ${dup[0].name} for this supplier, invoice and mark. Nothing was created.`);
    }
    const [id] = await call('purchase.order', 'create', {
      vals_list: [{
        partner_id: state.vendor_id,
        partner_ref: r.base,
        currency_id: IDS.currency[v.currency],
        order_line: lines(r.base, 'product_qty', IDS.purchaseTax),
      }],
    });
    state.po_id = id;
    save();
  }

  let po = await read('purchase.order', state.po_id!, ['name', 'state', 'invoice_ids']);
  state.po_name = po.name;
  if (po.state !== 'purchase') {
    if (['draft', 'sent'].includes(po.state)) await call('purchase.order', 'button_confirm', { ids: [state.po_id] });
    // This company approves every purchase order in a second step (purchase managers only).
    await call('purchase.order', 'button_approve', { ids: [state.po_id] });
    po = await read('purchase.order', state.po_id!, ['name', 'state', 'invoice_ids']);
    save();
    if (po.state !== 'purchase') {
      throw new Error(`Purchase order ${po.name} is waiting for approval. The Odoo user behind the API key is not allowed to approve purchases. Approve it in Odoo (or use a purchase manager's API key), then send again.`);
    }
  }

  if (!state.bill_id) {
    if (!po.invoice_ids.length) {
      await call('purchase.order', 'action_create_invoice', { ids: [state.po_id] });
      po = await read('purchase.order', state.po_id!, ['invoice_ids']);
    }
    if (!po.invoice_ids.length) throw new Error(`Odoo did not create a bill for ${state.po_name}.`);
    state.bill_id = po.invoice_ids[0] as number;
    await call('account.move', 'write', {
      ids: [state.bill_id], vals: { invoice_date: v.date, ref: r.base },
    });
    save();
  }
  const bill = await read('account.move', state.bill_id!, ['amount_total']);
  if (Math.abs(bill.amount_total - v.amount) > 0.005) {
    throw new Error(`The draft bill for ${state.po_name} shows ${bill.amount_total}, not ${v.amount}. Check it in Odoo.`);
  }

  if (!state.bill_photo) {
    state.bill_photo = await attachPhoto(state.bill_id!, v, photo);
    save();
  }

  if (!state.so_id) {
    const [id] = await call('sale.order', 'create', {
      vals_list: [{
        partner_id: v.customer_id,
        client_order_ref: r.sale,
        pricelist_id: IDS.pricelist[v.currency],
        order_line: lines(r.sale, 'product_uom_qty', IDS.saleTax),
      }],
    });
    state.so_id = id;
    save();
  }

  let so = await read('sale.order', state.so_id!, ['name', 'state', 'invoice_ids']);
  state.so_name = so.name;
  if (['draft', 'sent'].includes(so.state)) {
    await call('sale.order', 'action_confirm', { ids: [state.so_id] });
  }

  if (!state.inv_id) {
    if (!so.invoice_ids.length) {
      const ctx = { active_model: 'sale.order', active_ids: [state.so_id], active_id: state.so_id };
      const [wizard] = await call('sale.advance.payment.inv', 'create', {
        vals_list: [{ advance_payment_method: 'delivered' }], context: ctx,
      });
      await call('sale.advance.payment.inv', 'create_invoices', { ids: [wizard], context: ctx });
      so = await read('sale.order', state.so_id!, ['invoice_ids']);
    }
    if (!so.invoice_ids.length) throw new Error(`Odoo did not create an invoice for ${state.so_name}.`);
    state.inv_id = so.invoice_ids[0] as number;
    await call('account.move', 'write', { ids: [state.inv_id], vals: { invoice_date: v.date } });
    save();
  }

  if (!state.inv_photo) {
    state.inv_photo = await attachPhoto(state.inv_id!, v, photo);
    save();
  }
}

// ---------- phase 2: post the bill, pay it in cash, post the invoice ----------

export async function postAndPay(v: VoucherRow, state: OdooState, save: Save) {
  const r = refs(v);

  let bill = await read('account.move', state.bill_id!, ['name', 'state', 'payment_state', 'amount_total']);
  if (bill.state === 'draft') {
    if (Math.abs(bill.amount_total - v.amount) > 0.005) {
      throw new Error(`The draft bill total (${bill.amount_total}) no longer matches the voucher (${v.amount}). Check it in Odoo.`);
    }
    await call('account.move', 'action_post', { ids: [state.bill_id] });
    bill = await read('account.move', state.bill_id!, ['name', 'state', 'payment_state']);
  }
  state.bill_name = bill.name;
  save();

  if (!['paid', 'in_payment'].includes(bill.payment_state)) {
    const ctx = { active_model: 'account.move', active_ids: [state.bill_id], active_id: state.bill_id };
    const [wizard] = await call('account.payment.register', 'create', {
      vals_list: [{
        journal_id: IDS.cashJournal[v.currency],
        amount: v.amount,
        payment_date: v.date,
        communication: r.memo,
      }],
      context: ctx,
    });
    await call('account.payment.register', 'action_create_payments', { ids: [wizard], context: ctx });
  }
  if (!state.payment_name) {
    const paid = await read('account.move', state.bill_id!, ['matched_payment_ids']);
    if (paid.matched_payment_ids.length) {
      const pay = await read('account.payment', paid.matched_payment_ids[0], ['name']);
      state.payment_id = pay.id;
      state.payment_name = pay.name;
    }
    save();
  }

  let inv = await read('account.move', state.inv_id!, ['name', 'state']);
  if (inv.state === 'draft') {
    await call('account.move', 'action_post', { ids: [state.inv_id] });
    inv = await read('account.move', state.inv_id!, ['name', 'state']);
  }
  state.inv_name = inv.name;
  state.posted = true;
  save();
}

export function links(state: OdooState) {
  // Odoo 18+ record address: /odoo/<model>/<id> opens the form view.
  const web = (model: string, id?: number) => (id ? `${URL_()}/odoo/${model}/${id}` : null);
  return {
    po: web('purchase.order', state.po_id),
    bill: web('account.move', state.bill_id),
    so: web('sale.order', state.so_id),
    invoice: web('account.move', state.inv_id),
    payment: web('account.payment', state.payment_id),
  };
}

// ---------- check: does Odoo still agree with the voucher? ----------

export type Check = { item: string; ok: boolean; expected: string; found: string };

/** Reads the voucher's documents back from Odoo and compares them with what was paid. */
export async function checkVoucher(v: VoucherRow, state: OdooState, expectPosted: boolean): Promise<Check[]> {
  const r = refs(v);
  const checks: Check[] = [];
  const add = (item: string, expected: unknown, found: unknown, ok = String(expected) === String(found)) =>
    checks.push({ item, ok, expected: String(expected), found: String(found ?? 'missing') });
  const near = (a: number, b: number) => Math.abs(a - b) < 0.005;
  const one = async (model: string, id: number | undefined, fields: string[]) => {
    if (!id) return null;
    const rows = await call<Row[]>(model, 'search_read', { domain: [['id', '=', id]], fields, limit: 1 });
    return rows[0] ?? null;
  };

  const po = await one('purchase.order', state.po_id, ['name', 'state', 'amount_total', 'partner_ref', 'partner_id', 'currency_id']);
  add('Purchase order exists', 'yes', po ? 'yes' : 'no');
  if (po) {
    add(`${po.name} state`, 'purchase', po.state);
    add(`${po.name} total`, v.amount, po.amount_total, near(po.amount_total, v.amount));
    add(`${po.name} vendor reference`, r.base, po.partner_ref);
    add(`${po.name} currency`, v.currency, po.currency_id?.[1]);
  }

  const bill = await one('account.move', state.bill_id, ['name', 'state', 'amount_total', 'payment_state', 'ref', 'invoice_date']);
  add('Vendor bill exists', 'yes', bill ? 'yes' : 'no');
  if (bill) {
    add('Vendor bill total', v.amount, bill.amount_total, near(bill.amount_total, v.amount));
    add('Vendor bill date', v.date, bill.invoice_date);
    add('Vendor bill state', expectPosted ? 'posted' : 'draft', bill.state);
    if (expectPosted) add('Vendor bill payment', 'paid', bill.payment_state, ['paid', 'in_payment'].includes(bill.payment_state));
  }

  if (expectPosted) {
    const pay = await one('account.payment', state.payment_id, ['name', 'amount', 'memo', 'journal_id', 'state']);
    add('Cash payment exists', 'yes', pay ? 'yes' : 'no');
    if (pay) {
      add(`${pay.name} amount`, v.amount, pay.amount, near(pay.amount, v.amount));
      add(`${pay.name} memo`, r.memo, pay.memo);
      add(`${pay.name} journal`, IDS.cashJournal[v.currency], pay.journal_id?.[0]);
    }
  }

  const so = await one('sale.order', state.so_id, ['name', 'state', 'amount_total', 'client_order_ref', 'partner_id']);
  add('Sales order exists', 'yes', so ? 'yes' : 'no');
  if (so) {
    add(`${so.name} state`, 'sale', so.state);
    add(`${so.name} total`, v.amount, so.amount_total, near(so.amount_total, v.amount));
    add(`${so.name} customer`, v.customer_id, so.partner_id?.[0]);
    add(`${so.name} customer reference`, r.sale, so.client_order_ref);
  }

  const inv = await one('account.move', state.inv_id, ['name', 'state', 'amount_total', 'partner_id']);
  add('Customer invoice exists', 'yes', inv ? 'yes' : 'no');
  if (inv) {
    add('Customer invoice total', v.amount, inv.amount_total, near(inv.amount_total, v.amount));
    add('Customer invoice customer', v.customer_id, inv.partner_id?.[0]);
    add('Customer invoice state', expectPosted ? 'posted' : 'draft', inv.state);
  }
  return checks;
}
