"use client";

import { useEffect, useRef, useState } from "react";
import type { Voucher } from "@/lib/types";
import {
  ChangeNote, OdooLine, StatusChip, TopBar, VoucherSheet, api, clock, howPaid, money, useToast, useVouchers, voucherNo,
} from "./shared";

const MAX_PHOTO_BYTES = 7_000_000;

/**
 * A JPEG from the camera is sent exactly as it is, byte for byte, so the photo
 * in Odoo is the photo that was taken. Only other formats (PNG, HEIC, WebP) or
 * files over 7 MB are converted, at high quality.
 */
async function readPhoto(file: File): Promise<{ data: string; original: boolean }> {
  if (file.type === "image/jpeg" && file.size <= MAX_PHOTO_BYTES) {
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    return { data, original: true };
  }
  const img = await createImageBitmap(file);
  const scale = Math.min(1, 4000 / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
  return { data: canvas.toDataURL("image/jpeg", 0.92), original: false };
}

export function AmjadQueue({ name }: { name: string }) {
  const { toast, node: toastNode } = useToast();
  const audio = useRef<AudioContext | null>(null);
  const [alertsOn, setAlertsOn] = useState(false);
  const [freshId, setFreshId] = useState<number | null>(null);
  const [viewing, setViewing] = useState<Voucher | null>(null);
  const [paying, setPaying] = useState<Voucher | null>(null);
  const [find, setFind] = useState("");

  function chime() {
    const ctx = audio.current;
    if (!ctx) return;
    [660, 880].forEach((freq, i) => {
      const osc = ctx.createOscillator(); const gain = ctx.createGain();
      osc.frequency.value = freq; osc.connect(gain); gain.connect(ctx.destination);
      const t = ctx.currentTime + i * 0.18;
      gain.gain.setValueAtTime(0.25, t); gain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
      osc.start(t); osc.stop(t + 0.36);
    });
  }

  const { vouchers, live, reload } = useVouchers((type, v) => {
    if (type === "waiting") {
      const text = `${v.currency} ${money(v.amount)} ${howPaid(v)} to ${v.paid_to}`;
      setFreshId(v.id);
      toast(`New voucher: ${text}`);
      chime();
      if ("Notification" in window && Notification.permission === "granted") {
        const n = new Notification("New payment voucher", {
          body: `${text}\nMark ${v.mark}, invoice ${v.invoice_no}`, icon: "/brand/karam-alarab-favicon.png", tag: `pv-${v.id}`,
        });
        n.onclick = () => { window.focus(); n.close(); };
      }
    }
    if (type === "edited") {
      const what = v.changes.map((c) => `${c.field} ${c.from} → ${c.to}`).join("; ");
      setFreshId(v.id);
      toast(`${voucherNo(v.id)} changed by Ameer: ${what}`);
      chime();
      if ("Notification" in window && Notification.permission === "granted") {
        const n = new Notification(`${voucherNo(v.id)} was changed by Ameer`, {
          body: `${what}\nPay against the newly printed voucher only.`, icon: "/brand/karam-alarab-favicon.png", tag: `pv-${v.id}-v${v.version}`,
        });
        n.onclick = () => { window.focus(); n.close(); };
      }
      // Never let him finish paying a version that no longer exists.
      setPaying((p) => (p?.id === v.id ? null : p));
      setViewing((p) => (p?.id === v.id ? v : p));
    }
    if (type === "odoo") {
      if (v.odoo_status === "failed") toast(`${voucherNo(v.id)}: Odoo stopped. See the Paid list.`);
      if (v.odoo_status === "drafts") toast(`${voucherNo(v.id)} is in Odoo as drafts.`);
      if (v.odoo_status === "posted") toast(`${voucherNo(v.id)} is confirmed, posted and paid in Odoo.`);
    }
  });

  const waiting = vouchers.filter((v) => v.status === "waiting");
  const needle = find.trim().toLowerCase();
  const allPaid = vouchers.filter((v) => v.status === "paid");
  const paid = allPaid.filter((v) => !needle ||
    [voucherNo(v.id), v.paid_to, v.invoice_no, v.mark, v.customer_name ?? "", String(v.amount), v.group_ref ?? ""]
      .some((t) => t.toLowerCase().includes(needle))).slice(0, 30);

  useEffect(() => {
    document.title = (waiting.length ? `(${waiting.length}) ` : "") + "Payments to make, Payment vouchers";
  }, [waiting.length]);

  // Browsers only allow sound after a click, so alerts are switched on once per visit.
  async function turnOnAlerts() {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    audio.current = new Ctx();
    if ("Notification" in window && Notification.permission === "default") await Notification.requestPermission();
    setAlertsOn(true);
    chime();
    toast("Alerts are on. Keep this tab open.");
  }

  async function sendToOdoo(v: Voucher, post: boolean) {
    if (post && !confirm("Confirm both orders, post the bill and invoice, and record the cash payment in Odoo?\n\nUse this only if you have not already confirmed them in Odoo yourself.")) return;
    try { await api(`/api/vouchers/${v.id}/odoo`, { post }); }
    catch (err) { toast((err as Error).message); void reload(); }
  }

  return (
    <>
      <TopBar name={name} live={live} />

      <main className="queue">
        <header>
          <h2>{waiting.length ? `Payments to make (${waiting.length})` : "Payments to make"}</h2>
        </header>

        {!alertsOn && (
          <div className="alertbar">
            <span>Turn on alerts to get a sound and a desktop notification when Ameer prints a voucher.</span>
            <button className="btn quiet" onClick={turnOnAlerts}>Turn on alerts</button>
          </div>
        )}

        {waiting.length === 0 && (
          <p className="empty">Nothing to pay right now. New vouchers appear here the moment Ameer prints them.</p>
        )}
        {waiting.map((v) => (
          <article key={v.id} className={`due${v.id === freshId ? " fresh" : ""}`}>
            <div>
              <div className="sum">{money(v.amount)} <small>{v.currency} {howPaid(v)}</small></div>
              <div className="to">{v.paid_to}</div>
              <div className="ref">
                {voucherNo(v.id)}{v.version > 1 ? ` version ${v.version}` : ""}, invoice {v.invoice_no}, mark {v.mark}, printed {clock(v.created_at)} by {v.created_by}
              </div>
            </div>
            <div className="acts">
              <button className="btn quiet" onClick={() => setViewing(v)}>View voucher</button>
              <button className="btn pay" onClick={() => setPaying(v)}>Paid, add photo</button>
            </div>
            <ChangeNote v={v} />
          </article>
        ))}

        {allPaid.length > 0 && (
          <section className="done">
            <div className="loghead">
              <h3>Paid</h3>
              <div className="filters">
                <input type="search" value={find} onChange={(e) => setFind(e.target.value)}
                  placeholder="Search by supplier, mark, invoice or reference" aria-label="Search paid vouchers" />
              </div>
            </div>
            {paid.length === 0 && <p className="empty">No paid voucher matches that search.</p>}
            <ul>
              {paid.map((v) => (
                <li key={v.id}>
                  <div className="row">
                    <span>{voucherNo(v.id)} to {v.paid_to}, mark {v.mark}, #{v.group_ref}</span>
                    <span>{v.currency} {money(v.amount)} <StatusChip v={v} /></span>
                  </div>
                  <div className="row odooline">
                    <OdooLine v={v} />
                    <span className="acts">
                      {(v.odoo_status === "failed" || !v.odoo_status) && (
                        <button className="btn quiet" onClick={() => sendToOdoo(v, false)}>Send to Odoo again</button>
                      )}
                      {v.odoo_status === "drafts" && v.method === "Cash" && (
                        <button className="btn quiet" onClick={() => sendToOdoo(v, true)}>Confirm, post and pay from here</button>
                      )}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>

      {viewing && (
        <div className="modal" onClick={(e) => { if (e.target === e.currentTarget) setViewing(null); }}>
          <div>
            <VoucherSheet v={viewing} />
            <div className="acts">
              <button className="btn quiet" onClick={() => setViewing(null)}>Close</button>
              <button className="btn" onClick={() => { void api(`/api/vouchers/${viewing.id}/printed`, {}); window.print(); }}>Print</button>
            </div>
          </div>
        </div>
      )}

      {paying && (
        <PayDialog
          v={paying}
          onClose={() => setPaying(null)}
          onPaid={() => {
            toast(`${voucherNo(paying.id)} marked as paid. Sending to Odoo.`);
            setPaying(null);
            void reload();
          }}
        />
      )}

      {toastNode}
    </>
  );
}

/** Amjad confirms the cash handover: the signed voucher photo plus the WhatsApp group reference. */
function PayDialog({ v, onClose, onPaid }: { v: Voucher; onClose: () => void; onPaid: () => void }) {
  const suggest = v.suggest ?? { prefix: "", ref: "" };
  const [ref, setRef] = useState(suggest.ref || suggest.prefix);
  const [photo, setPhoto] = useState<string | null>(null);
  const [photoInfo, setPhotoInfo] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function choose(file?: File) {
    setPhoto(null); setNote(""); setPhotoInfo("");
    if (!file) return;
    try {
      const read = await readPhoto(file);
      setPhoto(read.data);
      setPhotoInfo(read.original
        ? `${file.name}, sent to Odoo exactly as taken (${(file.size / 1e6).toFixed(1)} MB)`
        : `${file.name}, converted to JPEG because it is ${file.type === "image/jpeg" ? "over 7 MB" : "not a JPEG"}`);
    }
    catch { setNote("That file is not a photo this browser can read. Use a JPG or PNG."); }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!photo) { setNote("Add the photo of the signed voucher."); return; }
    setBusy(true); setNote("");
    try {
      await api(`/api/vouchers/${v.id}/paid`, { photo, group_ref: ref, suggested_ref: suggest.ref || null, photo_name: photoInfo, version: v.version });
      onPaid();
    } catch (err) {
      setNote((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="modal">
      <div>
        <form className="payform" onSubmit={submit} noValidate>
          <h3>{v.currency} {money(v.amount)} {howPaid(v)} to {v.paid_to}</h3>
          <ChangeNote v={v} />
          <label className="field"><span>Photo of the signed voucher</span>
            <input type="file" accept="image/*" onChange={(e) => choose(e.target.files?.[0])} />
          </label>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {photo && <img src={photo} alt="Signed voucher" />}
          {photoInfo && <em className="hint photoinfo">{photoInfo}</em>}
          <label className="field"><span>WhatsApp group reference</span>
            <input value={ref} onChange={(e) => setRef(e.target.value)} inputMode="numeric" autoComplete="off" />
            <em className="hint">
              {suggest.ref
                ? `Next number for ${v.mark}. Change it if the group shows a different one.`
                : `First voucher for ${v.mark} here: type the counter after ${suggest.prefix || "the mark number"}. Later ones count up by themselves.`}
            </em>
          </label>
          <p className="formnote" role="alert">{note}</p>
          <div className="acts">
            <button type="button" className="btn quiet" onClick={onClose}>Cancel</button>
            <button className="btn pay" disabled={busy}>Mark as paid and send to Odoo</button>
          </div>
        </form>
      </div>
    </div>
  );
}
