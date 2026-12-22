import { audit, listAudit, verifyChain } from "@/lib/audit";
import { requireSession } from "@/lib/session";
import { listRows } from "@/lib/vouchers";

export const dynamic = "force-dynamic";

/** Everything, as one JSON file to keep outside the app. */
export async function GET() {
  const auth = await requireSession("developer", "Only the developer exports the history.");
  if (auth.error) return auth.error;
  audit({ kind: "history.exported", actor: auth.session.name, summary: "Full history exported" });
  const body = JSON.stringify({
    exported_at: new Date().toISOString(),
    chain: verifyChain(),
    vouchers: listRows(),
    entries: listAudit({ limit: 5000 }).reverse(),
  }, null, 1);
  return new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="voucher-history-${new Date().toISOString().slice(0, 10)}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
