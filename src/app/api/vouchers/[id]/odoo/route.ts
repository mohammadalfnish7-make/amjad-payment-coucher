import { audit } from "@/lib/audit";
import { fail, readJson, requireSession } from "@/lib/session";
import { getRow, isRunning, runOdoo } from "@/lib/vouchers";

/** Send again after a failure, or continue from drafts to posted and paid. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireSession();
  if (auth.error) return auth.error;
  if (auth.session.role === "ameer") return fail(403, "Only Amjad sends vouchers to Odoo.");
  const actor = auth.session.name;
  const id = Number((await params).id);
  const body = await readJson(req);
  if (!body) return fail(400, "The request could not be read.");
  const row = getRow(id);
  if (!row) return fail(404, "That voucher no longer exists.");
  const post = body.post === true;
  // The developer may send the drafts again after a failure, but confirming and paying stays with Amjad.
  if (post && auth.session.role !== "amjad") return fail(403, "Only Amjad confirms, posts and pays in Odoo.");
  const reject = (message: string) => {
    audit({ kind: "rejected", actor, voucherId: id, summary: `${post ? "Post and pay" : "Send to Odoo"} refused: ${message}` });
    return fail(409, message);
  };
  if (row.status !== "paid") return reject("Mark the voucher as paid first.");
  // The automatic payment step records a cash payment; a cheque has to be registered in Odoo by hand.
  if (post && row.method !== "Cash") return reject("This voucher was paid by cheque. Confirm it and register the cheque payment in Odoo by hand.");
  if (!row.customer_id) return reject("This voucher has no Odoo customer, so it cannot be sent from here.");
  if (row.odoo_status === "posted") return reject("This voucher is already posted in Odoo.");
  if (isRunning(id)) return reject("Odoo is still working on this voucher.");
  void runOdoo(id, { post, actor, reason: post ? "post and pay requested" : "sent again" });
  return Response.json({ ok: true }, { status: 202 });
}
