// Odoo 19 JSON-2 client and the voucher posting sequence.
//
// One paid voucher becomes, in order:
//   purchase order -> vendor bill (+ voucher photo) -> [post, cash payment]
//   sales order    -> customer invoice (+ voucher photo) -> [post]
// The steps in brackets only run in the "post" phase. Every step records the
// Odoo id it produced in `state`, so a retry continues instead of duplicating.

import crypto from "node:crypto";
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

/** Odoo fingerprints attachments with SHA-1. */
const photoSha1 = (photo: Buffer) => crypto.createHash('sha1').update(photo).digest('hex');

async function attachPhoto(model: string, recordId: number, v: VoucherRow, photo: Buffer): Promise<number> {
  const [id] = await call<number[]>('ir.attachment', 'create', {
    vals_list: [{
      name: `Payment voucher PV-${String(v.id).padStart(4, '0')}.jpg`,
      type: 'binary',
      datas: photo.toString('base64'),
      mimetype: 'image/jpeg',
      res_model: model,
      res_id: recordId,
    }],
    // Odoo normally shrinks uploaded images to 1920 px at reduced quality.
    // This keeps the signed voucher photo exactly as it was taken.
    context: { image_no_postprocess: true },
  });
  // Read back what Odoo stored: its fingerprint must equal the photo's.
  const [stored] = await call<Row[]>('ir.attachment', 'read', { ids: [id], fields: ['checksum', 'file_size'] });
  const sha1 = photoSha1(photo);
  if (stored.checksum !== sha1) {
    await call('ir.attachment', 'unlink', { ids: [id] }).catch(() => {}); // do not leave an altered copy behind
    throw new Error(`The photo stored in Odoo on ${model} ${recordId} is not identical to the signed voucher photo (Odoo has ${stored.file_size} bytes, the photo is ${photo.length}).`);
  }
  audit({ kind: 'photo.verified', summary: `Photo in Odoo is identical to the signed voucher photo (${model}, ${photo.length} bytes)`, detail: { model, record: recordId, attachment: id, sha1, bytes: photo.length } });
  // Bills and invoices show the photo beside the form, as when uploaded by hand. Orders have no such panel.
  if (model === 'account.move') {
    await call(model, 'write', { ids: [recordId], vals: { message_main_attachment_id: id } }).catch(() => {});
  }
  return id;
}

/**
 * Runs the purchase side and the sales side independently: a problem on one
 * (for example an order waiting for approval) must not hold back the other.
 */
async function bothSides(purchase: () => Promise<void>, sales: () => Promise<void>, doneNote: (failed: string) => string) {
  const problems: string[] = [];
  for (const [side, run] of [['Purchase side', purchase], ['Sales side', sales]] as const) {
    try { await run(); } catch (err) {
      problems.push(`${side}: ${(err as Error).message}`);
      audit({ kind: 'odoo.side.failed', summary: `${side} stopped: ${(err as Error).message}`.slice(0, 400) });
    }
  }
  if (problems.length) throw new Error(problems.join(' | ') + (problems.length === 1 ? ' ' + doneNote(problems[0]) : ''));
}

/** Quotation -> sales order -> draft customer invoice with the voucher photo. Safe to run again. */
async function confirmAndInvoice(v: VoucherRow, photo: Buffer, state: OdooState, save: Save) {
  let so = await read('sale.order', state.so_id!, ['name', 'state', 'invoice_ids']);
  if (['draft', 'sent'].includes(so.state)) {
    await call('sale.order', 'action_confirm', { ids: [state.so_id] });
    so = await read('sale.order', state.so_id!, ['name', 'state', 'invoice_ids']);
    if (so.state !== 'sale') throw new Error(`Quotation ${so.name} could not be confirmed (it is "${so.state}"). Check it in Odoo.`);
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
  const inv = await read('account.move', state.inv_id!, ['amount_total', 'state']);
  if (inv.state === 'draft' && Math.abs(inv.amount_total - v.amount) > 0.005) {
    throw new Error(`The draft invoice for ${state.so_name} shows ${inv.amount_total}, not ${v.amount}. Check it in Odoo.`);
  }
  if (!state.inv_photo) {
    state.inv_photo = await attachPhoto('account.move', state.inv_id!, v, photo);
    save();
  }
}

// ---------- phase 1: draft purchase order; sales order confirmed with a draft invoice ----------

export async function createDrafts(v: VoucherRow, photo: Buffer, state: OdooState, save: Save) {
  const r = refs(v);
  const lines = (note: string, qtyField: string, tax: number) => [
    [0, 0, { product_id: IDS.product, [qtyField]: 1, price_unit: v.amount, tax_ids: [[6, 0, [tax]]] }],
    [0, 0, { display_type: 'line_note', name: note, [qtyField]: 0 }],
  ];

  const purchaseSide = async () => {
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
        throw new Error(`Odoo already has purchase order ${dup[0].name} for this supplier, invoice and mark. No new one was created.`);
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
    const po = await read('purchase.order', state.po_id!, ['name', 'amount_total']);
    state.po_name = po.name;
    save();
    if (Math.abs(po.amount_total - v.amount) > 0.005) {
      throw new Error(`Purchase order ${po.name} shows ${po.amount_total}, not ${v.amount}. Check it in Odoo.`);
    }
    if (!state.po_photo) {
      state.po_photo = await attachPhoto('purchase.order', state.po_id!, v, photo);
      save();
    }
  };

  const salesSide = async () => {
    if (!state.so_id) {
      const dup = await call<Row[]>('sale.order', 'search_read', {
        domain: [['partner_id', '=', v.customer_id], ['client_order_ref', '=', r.sale], ['state', '!=', 'cancel']],
        fields: ['name'], limit: 1,
      });
      if (dup.length) {
        throw new Error(`Odoo already has sales order ${dup[0].name} for this customer and reference. No new one was created.`);
      }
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
    const so = await read('sale.order', state.so_id!, ['name', 'amount_total']);
    state.so_name = so.name;
    save();
    if (Math.abs(so.amount_total - v.amount) > 0.005) {
      throw new Error(`Quotation ${so.name} shows ${so.amount_total}, not ${v.amount}. Check it in Odoo.`);
    }
    // Confirm the quotation into a sales order, create its draft invoice, and put the photo on the invoice.
    await confirmAndInvoice(v, photo, state, save);
  };

  await bothSides(purchaseSide, salesSide, (failed) =>
    failed.startsWith('Purchase') ? 'The sales order and draft invoice were created.' : 'The draft purchase order was created.');
}

// ---------- phase 2 (on request): confirm both orders, bill and pay, invoice ----------

export async function postAndPay(v: VoucherRow, photo: Buffer, state: OdooState, save: Save) {
  const r = refs(v);

  const purchaseSide = async () => {
    let po = await read('purchase.order', state.po_id!, ['name', 'state', 'invoice_ids']);
    if (po.state !== 'purchase') {
      if (['draft', 'sent'].includes(po.state)) await call('purchase.order', 'button_confirm', { ids: [state.po_id] });
      // This company approves every purchase order in a second step (purchase managers only).
      await call('purchase.order', 'button_approve', { ids: [state.po_id] });
      po = await read('purchase.order', state.po_id!, ['name', 'state', 'invoice_ids']);
      if (po.state !== 'purchase') {
        throw new Error(`Purchase order ${po.name} is waiting for approval. The Odoo user behind the API key is not allowed to approve purchases. Approve it in Odoo, then try again.`);
      }
    }

    if (!state.bill_id) {
      if (!po.invoice_ids.length) {
        await call('purchase.order', 'action_create_invoice', { ids: [state.po_id] });
        po = await read('purchase.order', state.po_id!, ['invoice_ids']);
      }
      if (!po.invoice_ids.length) throw new Error(`Odoo did not create a bill for ${state.po_name}.`);
      state.bill_id = po.invoice_ids[0] as number;
      await call('account.move', 'write', { ids: [state.bill_id], vals: { invoice_date: v.date, ref: r.base } });
      save();
    }
    if (!state.bill_photo) {
      state.bill_photo = await attachPhoto('account.move', state.bill_id!, v, photo);
      save();
    }

    let bill = await read('account.move', state.bill_id!, ['name', 'state', 'payment_state', 'amount_total']);
    if (bill.state === 'draft') {
      if (Math.abs(bill.amount_total - v.amount) > 0.005) {
        throw new Error(`The draft bill total (${bill.amount_total}) does not match the voucher (${v.amount}). Check it in Odoo.`);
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
  };

  const salesSide = async () => {
    await confirmAndInvoice(v, photo, state, save);
    let inv = await read('account.move', state.inv_id!, ['name', 'state', 'amount_total']);
    if (inv.state === 'draft') {
      if (Math.abs(inv.amount_total - v.amount) > 0.005) {
        throw new Error(`The draft invoice total (${inv.amount_total}) does not match the voucher (${v.amount}). Check it in Odoo.`);
      }
      await call('account.move', 'action_post', { ids: [state.inv_id] });
      inv = await read('account.move', state.inv_id!, ['name', 'state']);
    }
    state.inv_name = inv.name;
    save();
  };

  await bothSides(purchaseSide, salesSide, (failed) =>
    failed.startsWith('Purchase') ? 'The sales side was confirmed and invoiced.' : 'The purchase side was confirmed, billed and paid.');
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
export async function checkVoucher(v: VoucherRow, state: OdooState, expectPosted: boolean, photo: Buffer | null): Promise<Check[]> {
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

  const stateOk = (found: string) => (expectPosted ? found === 'purchase' || found === 'sale' : found !== 'cancel');
  const stage = expectPosted ? 'confirmed' : 'draft, or confirmed by hand';

  const po = await one('purchase.order', state.po_id, ['name', 'state', 'amount_total', 'partner_ref', 'partner_id', 'currency_id']);
  add('Purchase order exists', 'yes', po ? 'yes' : 'no');
  if (po) {
    add(`${po.name} state`, stage, po.state, stateOk(po.state));
    add(`${po.name} total`, v.amount, po.amount_total, near(po.amount_total, v.amount));
    add(`${po.name} supplier`, state.vendor_id, po.partner_id?.[0]);
    add(`${po.name} vendor reference`, r.base, po.partner_ref);
    add(`${po.name} currency`, v.currency, po.currency_id?.[1]);
  }

  const so = await one('sale.order', state.so_id, ['name', 'state', 'amount_total', 'client_order_ref', 'partner_id', 'currency_id']);
  add('Sales order exists', 'yes', so ? 'yes' : 'no');
  if (so) {
    add(`${so.name} state`, 'sale (confirmed)', so.state, so.state === 'sale');
    add(`${so.name} total`, v.amount, so.amount_total, near(so.amount_total, v.amount));
    add(`${so.name} customer`, v.customer_id, so.partner_id?.[0]);
    add(`${so.name} customer reference`, r.sale, so.client_order_ref);
    add(`${so.name} currency`, v.currency, so.currency_id?.[1]);
  }

  // Bill, payment and invoice only exist once the orders are confirmed.
  if (expectPosted || state.bill_id) {
    const bill = await one('account.move', state.bill_id, ['name', 'state', 'amount_total', 'payment_state', 'invoice_date']);
    add('Vendor bill exists', 'yes', bill ? 'yes' : 'no');
    if (bill) {
      add('Vendor bill total', v.amount, bill.amount_total, near(bill.amount_total, v.amount));
      add('Vendor bill date', v.date, bill.invoice_date);
      if (expectPosted) {
        add('Vendor bill state', 'posted', bill.state);
        add('Vendor bill payment', 'paid', bill.payment_state, ['paid', 'in_payment'].includes(bill.payment_state));
      }
    }
  }
  if (expectPosted) {
    const pay = await one('account.payment', state.payment_id, ['name', 'amount', 'memo', 'journal_id']);
    add('Cash payment exists', 'yes', pay ? 'yes' : 'no');
    if (pay) {
      add(`${pay.name} amount`, v.amount, pay.amount, near(pay.amount, v.amount));
      add(`${pay.name} memo`, r.memo, pay.memo);
      add(`${pay.name} journal`, IDS.cashJournal[v.currency], pay.journal_id?.[0]);
    }
  }
  {
    const inv = await one('account.move', state.inv_id, ['name', 'state', 'amount_total', 'partner_id']);
    add('Customer invoice exists', 'yes', inv ? 'yes' : 'no');
    if (inv) {
      add('Customer invoice total', v.amount, inv.amount_total, near(inv.amount_total, v.amount));
      add('Customer invoice customer', v.customer_id, inv.partner_id?.[0]);
      add('Customer invoice state', expectPosted ? 'posted' : 'draft, or posted by hand', inv.state,
        expectPosted ? inv.state === 'posted' : inv.state !== 'cancel');
    }
  }

  // The photo on each document must be byte-for-byte the signed voucher photo.
  const attached = ([['purchase order', state.po_photo], ['quotation', state.so_photo],
    ['vendor bill', state.bill_photo], ['customer invoice', state.inv_photo]] as const).filter(([, id]) => id);
  if (photo && attached.length) {
    const sha1 = photoSha1(photo);
    const rows = await call<Row[]>('ir.attachment', 'search_read', {
      domain: [['id', 'in', attached.map(([, id]) => id)]], fields: ['checksum', 'file_size'],
    });
    for (const [where, id] of attached) {
      const row = rows.find((x) => x.id === id);
      add(`Photo on ${where}`, `identical, ${photo.length} bytes`,
        row ? (row.checksum === sha1 ? `identical, ${row.file_size} bytes` : `different file, ${row.file_size} bytes`) : 'missing',
        row?.checksum === sha1);
    }
  }
  return checks;
}
