"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { WhatsAppShareSheet } from "./whatsapp-share";
import { WhatsAppIcon } from "./whatsapp-icon";
import { btnBrand, btnGhost, inputCls } from "./ui";

/** "Download Daily Report": pick a date, then the 4-page PDF downloads. */
export function DailyReportButton({ today, className, label = "Download Daily Report" }: { today: string; className?: string; label?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(today);
  const [busy, setBusy] = useState(false);
  const [share, setShare] = useState(false);
  const [err, setErr] = useState<string>();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const download = async () => {
    setErr(undefined);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return setErr("Choose a date.");
    if (date > today) return setErr("That date is in the future.");
    setBusy(true);
    try {
      const res = await fetch(`/api/daily-report?date=${date}`, { cache: "no-store" });
      if (!res.ok) throw new Error((await res.text()) || "Could not make the report.");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1] ?? `DailyReport_${date}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setOpen(false);
    } catch (e) {
      setErr(e instanceof Error && e.message !== "Failed to fetch" ? e.message : "Could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" className={className ?? btnBrand} onClick={() => setOpen(true)}>
        {label}
      </button>
      <dialog ref={ref} onClose={() => setOpen(false)} className="m-auto w-[min(92vw,380px)] rounded-2xl border-0 p-0 backdrop:bg-black/40">
        <form method="dialog" className="p-5" onSubmit={(e) => { e.preventDefault(); download(); }}>
          <h2 className="text-lg font-semibold">Daily report</h2>
          <p className="mb-3 text-sm text-mute">A 4-page PDF: retail by group, wholesale by group, payment receipts, and cash &amp; bank flow.</p>
          <input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} className={inputCls} autoFocus required />
          {err && <p className="mt-2 text-sm text-danger">{err}</p>}
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button type="button" className={btnGhost} onClick={() => setOpen(false)} disabled={busy}>Close</button>
            <button type="button" className={`${btnGhost} gap-1.5`} disabled={busy || !date || date > today} onClick={() => (setOpen(false), setShare(true))}><WhatsAppIcon className="size-[18px]" />WhatsApp</button>
            <button type="submit" className={btnBrand} disabled={busy}>{busy ? "Preparing PDF…" : "Download Daily Report"}</button>
          </div>
        </form>
      </dialog>
      <WhatsAppShareSheet href={`/api/pdf?doc=dailyreport&date=${date}`} open={share} onClose={() => setShare(false)} />
    </>
  );
}
