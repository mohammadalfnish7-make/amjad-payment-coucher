export type Role = "ameer" | "amjad" | "developer";
export type Session = { role: Role; name: string; exp: number };
export type Currency = "AED" | "USD";

/** A voucher as stored in SQLite. */
export type VoucherRow = {
  id: number;
  date: string;            // YYYY-MM-DD
  amount: number;
  currency: Currency;
  method: "Cash" | "Cheque";
  cheque_date: string | null;   // YYYY-MM-DD, the date written on the cheque (Cheque only)
  paid_to: string;         // supplier name
  invoice_no: string;      // "On account of"
  mark: string;            // customer mark, e.g. TL4455
  status: "waiting" | "paid";
  created_by: string;
  created_at: string;
  paid_at: string | null;
  vendor_id: number | null;      // Odoo supplier; empty = new supplier, created on sending
  customer_id: number | null;    // Odoo customer
  customer_name: string | null;
  group_ref: string | null;      // WhatsApp group reference, digits only
  odoo_status: "running" | "drafts" | "posted" | "failed" | null;
  odoo_state: string | null;     // JSON: ids of the Odoo documents created so far
  odoo_error: string | null;
  version: number;               // 1 when printed; +1 with every edit by Ameer
  edited_at: string | null;
  edited_by: string | null;
  last_change: string | null;    // JSON Change[]: what the latest edit changed
};

/** One field changed by an edit. */
export type Change = { field: string; from: string; to: string };

/** Ids and names of the Odoo documents created so far for one voucher. */
export type OdooState = {
  vendor_id?: number; vendor_created?: boolean;
  po_id?: number; po_name?: string; po_photo?: number;
  bill_id?: number; bill_photo?: number; bill_name?: string;
  payment_id?: number; payment_name?: string;
  so_id?: number; so_name?: string; so_photo?: number;
  inv_id?: number; inv_photo?: number; inv_name?: string;
  posted?: boolean;
};

/** A voucher as the browser sees it. */
export type Voucher = Omit<VoucherRow, "odoo_state" | "last_change"> & {
  changes: Change[];             // what the latest edit changed (empty if never edited)
  odoo: {
    po?: string; bill?: string; payment?: string; so?: string; invoice?: string;
    links: Record<"po" | "bill" | "so" | "invoice" | "payment", string | null>;
  };
  suggest?: { prefix: string; ref: string };
};

export type Partner = { id: number; name: string; place: string };

export type VoucherInput = Pick<VoucherRow,
  "date" | "amount" | "currency" | "method" | "cheque_date" | "paid_to" | "invoice_no" | "mark" | "vendor_id" | "customer_id"> & {
  customer_name: string;
};
