"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Voucher } from "@/lib/types";
import { OdooLine, TopBar, api, howPaid, money, useToast, useVouchers, voucherNo } from "./shared";

type Entry = {
  id: number; at: string; voucher_id: number | null; run_id: string | null;
  actor: string; kind: string; summary: string; detail: string | null; hash: string;
};
type Chain = { ok: boolean; entries: number; brokenAt: number | null };
type Check = { item: string; ok: boolean; expected: string; found: string };

const HOURS = 3600e3;

/** Why a voucher needs someone to look at it, or null when it is complete. */
function attention(v: Voucher): string | null {
  if (v.status === "waiting") {
    return Date.now() - Date.parse(v.created_at) > 2 * HOURS ? "Printed over 2 hours ago, not paid" : null;
  }
  if (v.odoo_status === "failed") return "Odoo send failed";
  if (v.odoo_status === "running") return null;
  if (!v.odoo_status) return "Paid but never sent to Odoo";
  if (v.odoo_status === "drafts") return "Paid, Odoo documents still drafts";
  return null;
}

const stage = (v: Voucher) =>
  v.status === "waiting" ? "Waiting for payment"
    : v.odoo_status === "posted" ? "Complete"
    : v.odoo_status === "drafts" ? "Drafts in Odoo"
    : v.odoo_status === "running" ? "Sending to Odoo"
    : v.odoo_status === "failed" ? "Odoo failed" : "Paid, not in Odoo";

const tone = (kind: string) =>
  /failed|error|rejected|mismatch|blocked|stuck|altered|skipped/.test(kind) ? "bad"
    : /paid|run\.end|check\.ok|created/.test(kind) ? "good" : "plain";

const stamp = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function DeveloperDashboard({ name }: { name: string }) {
  const { toast, node: toastNode } = useToast();
  const [selected, setSelected] = useState<number | "all">("all");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [chain, setChain] = useState<Chain | null>(null);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const selectedRef = useRef(selected);
  useEffect(() => { selectedRef.current = selected; });

  const load = useCallback(async (which: number | "all") => {
    try {
      const data = await api<{ entries: Entry[]; chain: Chain }>(`/api/audit${which === "all" ? "" : `?voucher=${which}`}`);
      if (selectedRef.current !== which) return; // a newer selection won
      setEntries(data.entries);
      setChain(data.chain);
    } catch (err) { toast((err as Error).message); }
  }, [toast]);

  // Any new history entry refreshes what is on screen.
  const { vouchers, live } = useVouchers(() => { void load(selectedRef.current); });
  useEffect(() => { void load(selected); setChecks(null); }, [selected, load]);

  const current = selected === "all" ? null : vouchers.find((v) => v.id === selected) ?? null;
  const flagged = vouchers.filter(attention);
  const shown = onlyProblems ? entries.filter((e) => tone(e.kind) === "bad") : entries;

  async function runCheck(v: Voucher) {
    setChecking(true); setChecks(null);
    try { setChecks((await api<{ checks: Check[] }>(`/api/vouchers/${v.id}/check`, {})).checks); }
    catch (err) { toast((err as Error).message); }
    finally { setChecking(false); }
  }

  return (
    <>
      <TopBar name={name} live={live} />

      <main className="trace">
        <header className="trace-head">
          <h2>Payment history</h2>
          <div className="facts">
            <span className={`fact ${chain ? (chain.ok ? "good" : "bad") : ""}`}>
              {!chain ? "Checking the record…"
                : chain.ok ? `Record intact, ${chain.entries} entries`
                : `Record altered at entry ${chain.brokenAt}`}
            </span>
            <span className={`fact ${flagged.length ? "bad" : "good"}`}>
              {flagged.length ? `${flagged.length} voucher${flagged.length > 1 ? "s" : ""} need attention` : "No voucher needs attention"}
            </span>
            <button className="btn quiet" onClick={async () => {
              try {
                const { sent } = await api<{ sent: string[] }>("/api/alerts/test", {});
                toast(`Test message sent to ${sent.join(", ")}.`);
              } catch (err) { toast((err as Error).message); }
            }}>Send test WhatsApp</button>
            <a className="btn quiet" href="/api/audit/export">Download full history</a>
          </div>
        </header>

        <div className="trace-grid">
          <nav className="vlist" aria-label="Vouchers">
            <button className={selected === "all" ? "on" : ""} onClick={() => setSelected("all")}>
              <b>All activity</b>
              <span>Sign-ins, vouchers, Odoo, newest first</span>
            </button>
            {vouchers.map((v) => {
              const flag = attention(v);
              return (
                <button key={v.id} className={`${selected === v.id ? "on" : ""}${flag ? " flag" : ""}`} onClick={() => setSelected(v.id)}>
                  <b>{voucherNo(v.id)} <em>{v.currency} {money(v.amount)}</em></b>
                  <span>{v.paid_to}, mark {v.mark}</span>
                  <span className={flag ? "why" : "stage"}>{flag ?? stage(v)}</span>
                </button>
              );
            })}
            {vouchers.length === 0 && <p className="empty">No vouchers yet.</p>}
          </nav>

          <section className="timeline">
            {current && (
              <div className="vcard">
                <h3>{voucherNo(current.id)}: {current.currency} {money(current.amount)} {howPaid(current)} to {current.paid_to}</h3>
                <dl>
                  <div><dt>Invoice</dt><dd>{current.invoice_no}</dd></div>
                  <div><dt>Mark</dt><dd>{current.mark}</dd></div>
                  <div><dt>Customer</dt><dd>{current.customer_name ?? "none"} {current.customer_id ? `(Odoo ${current.customer_id})` : ""}</dd></div>
                  <div><dt>Supplier in Odoo</dt><dd>{current.vendor_id ?? "new"}</dd></div>
                  <div><dt>Voucher date</dt><dd>{current.date}</dd></div>
                  <div><dt>Version</dt><dd>{current.version}{current.version > 1 ? `, last changed by ${current.edited_by}` : ", never edited"}</dd></div>
                  <div><dt>Printed</dt><dd>{stamp(current.created_at)} by {current.created_by}</dd></div>
                  <div><dt>Paid</dt><dd>{current.paid_at ? stamp(current.paid_at) : "not yet"}</dd></div>
                  <div><dt>Group reference</dt><dd>{current.group_ref ? `#${current.group_ref}` : "none"}</dd></div>
                </dl>
                <div className="row odooline"><OdooLine v={current} /></div>
                <div className="acts">
                  {current.status === "paid" && (
                    <a className="btn quiet" href={`/api/vouchers/${current.id}/photo`} target="_blank" rel="noopener">Signed voucher photo</a>
                  )}
                  {current.status === "paid" && (current.odoo_status === "failed" || !current.odoo_status) && (
                    <button className="btn quiet" onClick={async () => {
                      try { await api(`/api/vouchers/${current.id}/odoo`, { post: false }); toast("Sending the drafts to Odoo again."); setChecks(null); }
                      catch (err) { toast((err as Error).message); }
                    }}>Send to Odoo again</button>
                  )}
                  {current.odoo_status && current.odoo_status !== "running" && (
                    <button className="btn quiet" disabled={checking} onClick={() => runCheck(current)}>
                      {checking ? "Checking Odoo…" : "Check against Odoo"}
                    </button>
                  )}
                </div>
                {checks && (
                  <table className="checks">
                    <thead><tr><th>Point</th><th>Expected</th><th>In Odoo</th><th /></tr></thead>
                    <tbody>
                      {checks.map((c) => (
                        <tr key={c.item} className={c.ok ? "" : "bad"}>
                          <td>{c.item}</td><td>{c.expected}</td><td>{c.found}</td><td>{c.ok ? "Match" : "Different"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            <div className="tl-head">
              <h3>{current ? "From print to Odoo, oldest first" : "All activity, newest first"}</h3>
              <label><input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} /> Problems only</label>
            </div>

            {shown.length === 0 && (
              <p className="empty">
                {onlyProblems ? "No problems recorded here." : "Nothing recorded yet. History starts from the first action after this dashboard was added."}
              </p>
            )}
            <ol className="events">
              {shown.map((e) => (
                <li key={e.id} className={tone(e.kind)}>
                  <div className="ev-top">
                    <time dateTime={e.at}>{stamp(e.at)}</time>
                    <span className="actor">{e.actor}</span>
                    <code>{e.kind}</code>
                    {!current && e.voucher_id && (
                      <button className="jump" onClick={() => setSelected(e.voucher_id!)}>{voucherNo(e.voucher_id)}</button>
                    )}
                    {e.run_id && <span className="run">run {e.run_id}</span>}
                  </div>
                  <p>{e.summary}</p>
                  {e.detail && (
                    <details>
                      <summary>Details, entry {e.id}</summary>
                      <pre>{JSON.stringify(JSON.parse(e.detail), null, 2)}</pre>
                    </details>
                  )}
                </li>
              ))}
            </ol>
          </section>
        </div>
      </main>

      {toastNode}
    </>
  );
}
