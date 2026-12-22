import { searchPartners } from "@/lib/odoo";
import { fail, requireSession } from "@/lib/session";

/** Odoo suppliers or customers matching what Ameer typed. */
export async function GET(req: Request) {
  const auth = await requireSession();
  if (auth.error) return auth.error;
  const url = new URL(req.url);
  const kind = url.searchParams.get("kind") === "supplier" ? "supplier" : "customer";
  const text = (url.searchParams.get("q") ?? "").trim().slice(0, 60);
  try {
    return Response.json({ partners: await searchPartners(kind, text) });
  } catch (err) {
    return fail(502, (err as Error).message);
  }
}
