import { audit, requestInfo } from "@/lib/audit";
import { broadcast } from "@/lib/events";
import { fail, readJson, requireSession } from "@/lib/session";
import { cleanVoucher, diffVoucher, getRow, present, updateVoucher } from "@/lib/vouchers";

/** Ameer corrects a voucher that has not been paid yet. Amjad is told what changed. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireSession("ameer", "Only Ameer edits vouchers.");
  if (auth.error) return auth.error;
  const actor = auth.session.name;
  const id = Number((await params).id);
  const body = await readJson(req);
  if (!body) return fail(400, "The request could not be read.");
  const row = getRow(id);
  if (!row) return fail(404, "That voucher no longer exists.");
  const reject = (status: number, message: string) => {
    audit({ kind: "rejected", actor, voucherId: id, summary: `Edit refused: ${message}` });
    return fail(status, message);
  };
  if (row.status !== "waiting") {
    return reject(409, "This voucher is already paid, so it can no longer be changed. Correct it in Odoo if needed.");
  }
  if (Number(body.version) !== row.version) {
    return reject(409, "This voucher was changed in another window. Open it again to see the latest version.");
  }
  const { v, errors } = cleanVoucher(body);
  if (Object.keys(errors).length) return fail(422, "Check the highlighted fields.", { errors });

  const changes = diffVoucher(row, v);
  if (!changes.length) return Response.json({ voucher: present(row), changed: false });

  const saved = updateVoucher(row, v, changes, actor);
  if (!saved) return reject(409, "This voucher was paid or changed a moment ago. Open it again to see the latest version.");
  audit({
    kind: "voucher.edited", actor, voucherId: id,
    summary: `Voucher changed to version ${saved.version}: ${changes.map((c) => `${c.field} ${c.from} → ${c.to}`).join("; ")}`,
    detail: { version: saved.version, changes, before: { ...row, odoo_state: undefined, last_change: undefined }, ...requestInfo(req) },
  });
  const voucher = present(saved);
  broadcast("edited", voucher);
  audit({ kind: "alert.sent", voucherId: id, summary: `Amjad alerted that the voucher changed (version ${saved.version})` });
  return Response.json({ voucher, changed: true });
}
