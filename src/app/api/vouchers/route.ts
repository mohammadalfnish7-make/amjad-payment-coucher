import { audit, requestInfo } from "@/lib/audit";
import { broadcast } from "@/lib/events";
import { fail, readJson, requireSession } from "@/lib/session";
import { cleanVoucher, insertVoucher, listRows, present } from "@/lib/vouchers";

export async function GET() {
  const auth = await requireSession();
  if (auth.error) return auth.error;
  return Response.json({ vouchers: listRows().map(present) }, { headers: { "Cache-Control": "no-store" } });
}

/** Ameer prints a voucher: save it and alert Amjad. */
export async function POST(req: Request) {
  const auth = await requireSession("ameer", "Only Ameer prepares vouchers.");
  if (auth.error) return auth.error;
  const actor = auth.session.name;
  const body = await readJson(req);
  if (!body) return fail(400, "The request could not be read.");
  const { v, errors } = cleanVoucher(body);
  if (Object.keys(errors).length) {
    audit({ kind: "rejected", actor, summary: "Voucher not saved: fields missing or wrong", detail: { errors, sent: body } });
    return fail(422, "Check the highlighted fields.", { errors });
  }
  const row = insertVoucher(v, actor);
  audit({
    kind: "voucher.created", actor, voucherId: row.id,
    summary: `Voucher created and sent to print: ${v.currency} ${v.amount.toFixed(2)} ${v.method === "Cheque" ? `by cheque dated ${v.cheque_date}` : "cash"} to ${v.paid_to}, invoice ${v.invoice_no}, mark ${v.mark}`,
    detail: { ...v, supplier: v.vendor_id ? "chosen from Odoo" : "new supplier, not in Odoo", ...requestInfo(req) },
  });
  const voucher = present(row);
  broadcast("waiting", voucher);
  audit({ kind: "alert.sent", voucherId: row.id, summary: "Amjad alerted that a payment is waiting" });
  return Response.json({ voucher }, { status: 201 });
}
