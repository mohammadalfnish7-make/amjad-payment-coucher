import { audit } from "@/lib/audit";
import { fail, requireSession } from "@/lib/session";
import { getRow } from "@/lib/vouchers";

/** Records every extra copy of a voucher sent to a printer: a second paper copy is a double-payment risk. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireSession();
  if (auth.error) return auth.error;
  const row = getRow(Number((await params).id));
  if (!row) return fail(404, "That voucher no longer exists.");
  audit({
    kind: "voucher.reprinted", actor: auth.session.name, voucherId: row.id,
    summary: `Voucher printed again by ${auth.session.name} (status: ${row.status})`,
  });
  return Response.json({ ok: true });
}
