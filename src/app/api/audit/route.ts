import { listAudit, verifyChain } from "@/lib/audit";
import { fail, requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** History entries: one voucher's timeline (oldest first) or the latest activity (newest first). */
export async function GET(req: Request) {
  const auth = await requireSession("developer", "Only the developer reads the history.");
  if (auth.error) return auth.error;
  const voucher = Number(new URL(req.url).searchParams.get("voucher")) || undefined;
  try {
    return Response.json(
      { entries: listAudit({ voucherId: voucher }), chain: verifyChain() },
      { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return fail(500, (err as Error).message);
  }
}
