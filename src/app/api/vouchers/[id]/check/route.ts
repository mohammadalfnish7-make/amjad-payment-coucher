import fs from "node:fs";
import path from "node:path";
import { audit, trace } from "@/lib/audit";
import { photoDir } from "@/lib/db";
import { checkVoucher } from "@/lib/odoo";
import { fail, requireSession } from "@/lib/session";
import { getRow } from "@/lib/vouchers";
import type { OdooState } from "@/lib/types";

/** Reads the voucher's documents back from Odoo and compares them with what was paid. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireSession("developer", "Only the developer runs Odoo checks.");
  if (auth.error) return auth.error;
  const id = Number((await params).id);
  const row = getRow(id);
  if (!row) return fail(404, "That voucher no longer exists.");
  if (!row.odoo_status || row.odoo_status === "running") return fail(409, "There is nothing in Odoo to check yet.");
  const state = JSON.parse(row.odoo_state || "{}") as OdooState;
  try {
    const file = path.join(photoDir(), `${id}.jpg`);
    const photo = fs.existsSync(file) ? fs.readFileSync(file) : null;
    const checks = await trace.run({ voucherId: id, actor: auth.session.name }, () =>
      checkVoucher(row, state, row.odoo_status === "posted", photo));
    const wrong = checks.filter((c) => !c.ok);
    audit({
      kind: wrong.length ? "check.mismatch" : "check.ok", actor: auth.session.name, voucherId: id,
      summary: wrong.length
        ? `Odoo check found ${wrong.length} difference(s): ${wrong.map((c) => c.item).join("; ")}`
        : `Odoo check passed (${checks.length} points)`,
      detail: { checks },
    });
    return Response.json({ checks });
  } catch (err) {
    audit({ kind: "check.failed", actor: auth.session.name, voucherId: id, summary: `Odoo check could not run: ${(err as Error).message}` });
    return fail(502, (err as Error).message);
  }
}
