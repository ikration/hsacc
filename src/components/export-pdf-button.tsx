"use client";
import { useState } from "react";
import { btnGhost } from "./ui";
import { WhatsAppShareButton } from "./whatsapp-share";

/**
 * "Export PDF": downloads a PDF from /api/pdf (the shared branded template). Works on desktop and
 * mobile browsers; errors are shown instead of saving an error page as a file. The WhatsApp button next
 * to it sends the same document as a JPEG picture or a PDF, so every place with a PDF can be shared.
 */
export function ExportPdfButton({ href, label = "Export PDF", compact = false, className }: { href: string; label?: string; compact?: boolean; className?: string }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const download = async () => {
    if (busy) return;
    setErr(undefined);
    setBusy(true);
    try {
      const res = await fetch(href, { cache: "no-store" });
      if (!res.ok) throw new Error((await res.text()) || "Could not make the PDF.");
      const cd = res.headers.get("Content-Disposition") ?? "";
      const name = decodeURIComponent(cd.match(/filename\*=UTF-8''([^;]+)/)?.[1] ?? cd.match(/filename="([^"]+)"/)?.[1] ?? "document.pdf");
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
    } catch (e) {
      const m = e instanceof Error && e.message !== "Failed to fetch" ? e.message : "Could not reach the server. Check your connection and try again.";
      setErr(m);
      if (compact) window.setTimeout(() => setErr(undefined), 5000);
    } finally {
      setBusy(false);
    }
  };
  const icon = (
    <svg aria-hidden viewBox="0 0 20 20" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M11.5 2.5H5.5a1.5 1.5 0 0 0-1.5 1.5v12a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V7z" />
      <path d="M11.5 2.5V7H16M10 9.5v5M7.8 12.4 10 14.6l2.2-2.2" />
    </svg>
  );
  if (compact)
    return (
      <span className="no-print inline-flex items-center whitespace-nowrap">
      <button type="button" onClick={download} disabled={busy} title={err ?? "Export PDF"} aria-label={label} className={className ?? `no-print inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-semibold ${err ? "text-bad" : "text-navy"} hover:bg-tint disabled:opacity-50`}>
        {icon}
        <span>{busy ? "…" : err ? "Retry" : "PDF"}</span>
      </button>
      <WhatsAppShareButton compact href={href} />
      </span>
    );
  return (
    <>
    <span className="no-print relative inline-flex flex-col">
      <button type="button" onClick={download} disabled={busy} className={className ?? `${btnGhost} gap-1.5`}>
        {icon}
        {busy ? "Preparing PDF…" : label}
      </button>
      {err && <span role="alert" className="absolute top-full right-0 z-10 mt-1 w-56 rounded-lg border border-red-200 bg-red-50 px-2 py-1 text-xs text-bad shadow">{err}</span>}
    </span>
    <WhatsAppShareButton href={href} />
    </>
  );
}
