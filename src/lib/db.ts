import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config";

// One connection per server process, kept on globalThis so every route shares it.
const g = globalThis as unknown as { __pvDb?: DatabaseSync };

export function photoDir() {
  return path.join(config().storageDir, "photos");
}

export function db(): DatabaseSync {
  if (g.__pvDb) return g.__pvDb;
  const dir = config().storageDir;
  fs.mkdirSync(path.join(dir, "photos"), { recursive: true });
  const conn = new DatabaseSync(path.join(dir, "vouchers.db"));
  conn.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS vouchers (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      date          TEXT NOT NULL,
      amount        REAL NOT NULL,
      currency      TEXT NOT NULL,
      method        TEXT NOT NULL,
      paid_to       TEXT NOT NULL,
      invoice_no    TEXT NOT NULL,
      mark          TEXT NOT NULL,
      status        TEXT NOT NULL,
      created_by    TEXT NOT NULL,
      created_at    TEXT NOT NULL,
      paid_at       TEXT,
      vendor_id     INTEGER,
      customer_id   INTEGER,
      customer_name TEXT,
      group_ref     TEXT,
      odoo_status   TEXT,
      odoo_state    TEXT,
      odoo_error    TEXT
    );
    -- Last counter used in the WhatsApp group reference, per mark ("2103" for #44552103).
    CREATE TABLE IF NOT EXISTS counters (mark TEXT PRIMARY KEY, last TEXT NOT NULL);
    -- Append-only history; see lib/audit.ts.
    CREATE TABLE IF NOT EXISTS audit (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      at         TEXT NOT NULL,
      voucher_id INTEGER,
      run_id     TEXT,
      actor      TEXT NOT NULL,
      kind       TEXT NOT NULL,
      summary    TEXT NOT NULL,
      detail     TEXT,
      prev_hash  TEXT NOT NULL,
      hash       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS audit_voucher ON audit (voucher_id, id);
    -- A run cut short by a restart can be continued from Amjad's screen.
    UPDATE vouchers SET odoo_status = 'failed', odoo_error = 'The server restarted while sending. Send it again.'
      WHERE odoo_status = 'running';
  `);
  g.__pvDb = conn;
  return conn;
}
