import crypto from "node:crypto";
import { audit, requestInfo } from "@/lib/audit";
import { broadcast } from "@/lib/events";
import { configured } from "@/lib/odoo";
import { fail, readJson, requireSession } from "@/lib/session";
import { getRow, markDigits, markPaid, present, runOdoo } from "@/lib/vouchers";

/** Amjad paid the cash: store the signed voucher photo and group reference, then send to Odoo. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireSession("amjad", "Only Amjad marks vouchers as paid.");
  if (auth.error) return auth.error;
  const actor = auth.session.name;
  const id = Number((await params).id);
  const reject = (status: number, message: string) => {
    audit({ kind: "rejected", actor, voucherId: id, summary: `Mark as paid refused: ${message}` });
    return fail(status, message);
  };

  const body = await readJson(req, 12_000_000);
  if (!body) return reject(400, "The request could not be read. The photo may be too large.");
  const row = getRow(id);
  if (!row) return fail(404, "That voucher no longer exists.");
  if (row.status !== "waiting") return reject(409, "This voucher is already marked as paid.");
  // Amjad must be paying the version he is looking at, not one Ameer has since changed.
  if (Number(body.version) !== row.version) {
    return reject(409, `Ameer changed this voucher (now version ${row.version}). Check the new details and the newly printed voucher before paying.`);
  }

  const ref = String(body.group_ref ?? "").replace(/^#/, "").trim();
  const prefix = markDigits(row.mark);
  const counter = ref.slice(prefix.length);
  if (!/^\d+$/.test(ref) || !ref.startsWith(prefix) || !counter) {
    return reject(422, `The group reference is the mark number ${prefix} followed by the counter, digits only.`);
  }
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(body.photo ?? ""));
  const photo = m && Buffer.from(m[1], "base64");
  if (!photo || photo.length < 1000 || photo[0] !== 0xff || photo[1] !== 0xd8) {
    return reject(422, "Add the photo of the signed voucher.");
  }

  const paid = markPaid(row, ref, counter, photo);
  audit({
    kind: "voucher.paid", actor, voucherId: id,
    summary: `${row.method === "Cheque" ? `Cheque (dated ${row.cheque_date})` : "Cash"} handed over: ${row.currency} ${row.amount.toFixed(2)} to ${row.paid_to}, group reference #${ref}`,
    detail: {
      group_ref: ref, counter, suggested_ref: body.suggested_ref ?? null, version_paid: row.version,
      photo_sha256: crypto.createHash("sha256").update(photo).digest("hex"), photo_bytes: photo.length,
      photo_file: String(body.photo_name ?? "").slice(0, 200),
      ...requestInfo(req),
    },
  });
  const voucher = present(paid);
  broadcast("paid", voucher);

  if (!row.customer_id) {
    audit({ kind: "odoo.skipped", voucherId: id, summary: "Not sent to Odoo: the voucher has no Odoo customer" });
  } else if (!configured()) {
    audit({ kind: "odoo.skipped", voucherId: id, summary: "Not sent to Odoo: the Odoo connection is not set up" });
  } else {
    void runOdoo(id, { post: false, actor, reason: "marked as paid" });
  }
  return Response.json({ voucher });
}
