import { audit } from "./audit";
import { db } from "./db";
import type { VoucherRow } from "./types";

// Looks every 5 minutes for vouchers that were printed but not paid within
// 2 hours, and records each one once so the failure alert goes out.

const g = globalThis as unknown as { __pvWatch?: boolean };
const STUCK_AFTER_MS = 2 * 3600e3;

function sweep() {
  try {
    const cutoff = new Date(Date.now() - STUCK_AFTER_MS).toISOString();
    const rows = db().prepare(`SELECT * FROM vouchers v WHERE status = 'waiting' AND created_at < ?
      AND NOT EXISTS (SELECT 1 FROM audit a WHERE a.voucher_id = v.id AND a.kind = 'voucher.stuck')`).all(cutoff) as VoucherRow[];
    for (const v of rows) {
      audit({ kind: "voucher.stuck", voucherId: v.id, summary: "Printed more than 2 hours ago and still not marked as paid" });
    }
  } catch (err) {
    console.error("Stuck-voucher check failed:", (err as Error).message);
  }
}

export function startWatch() {
  if (g.__pvWatch) return;
  g.__pvWatch = true;
  setTimeout(sweep, 20_000).unref();
  setInterval(sweep, 5 * 60e3).unref();
}
