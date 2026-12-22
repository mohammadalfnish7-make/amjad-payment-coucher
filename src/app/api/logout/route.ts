import { audit } from "@/lib/audit";
import { endSession, getSession } from "@/lib/session";

export async function POST() {
  const session = await getSession();
  if (session) audit({ kind: "signout", actor: session.name, summary: `${session.name} signed out` });
  await endSession();
  return Response.json({ ok: true });
}
