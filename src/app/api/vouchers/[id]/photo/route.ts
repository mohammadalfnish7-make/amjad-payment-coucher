import fs from "node:fs";
import path from "node:path";
import { photoDir } from "@/lib/db";
import { fail, requireSession } from "@/lib/session";

/** The signed voucher photo Amjad uploaded. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireSession();
  if (auth.error) return auth.error;
  const file = path.join(photoDir(), `${Number((await params).id)}.jpg`);
  if (!fs.existsSync(file)) return fail(404, "No photo for this voucher.");
  return new Response(new Uint8Array(fs.readFileSync(file)), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, no-store" },
  });
}
