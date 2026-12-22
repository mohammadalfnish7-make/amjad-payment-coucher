import { audit } from "@/lib/audit";
import { fail, readJson, requireSession } from "@/lib/session";
import { getRow, isRunning, runOdoo } from "@/lib/vouchers";

/** Send again after a failure, or continue from drafts to posted and paid. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireSession("amjad", "Only Amjad sends vouchers to Odoo.");
  if (auth.error) return auth.error;
  const actor = auth.session.name;
  const id = Number((await params).id);
  const body = await readJson(req);
  if (!body) return fail(400, "The request could not be read.");
  const row = getRow(id);
  if (!row) return fail(404, "That voucher no longer exists.");
  const post = body.post === true;
  const reject = (message: string) => {
    audit({ kind: "rejected", actor, voucherId: id, summary: `${post ? "Post and pay" : "Send to Odoo"} refused: ${message}` });
    return fail(409, message);
  };
  if (row.status !== "paid") return reject("Mark the voucher as paid first.");
  if (!row.customer_id) return reject("This voucher has no Odoo customer, so it cannot be sent from here.");
  if (row.odoo_status === "posted") return reject("This voucher is already posted in Odoo.");
  if (isRunning(id)) return reject("Odoo is still working on this voucher.");
  void runOdoo(id, { post, actor, reason: post ? "post and pay requested" : "sent again" });
  return Response.json({ ok: true }, { status: 202 });
}
