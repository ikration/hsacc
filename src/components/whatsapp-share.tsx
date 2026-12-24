"use client";
import { useEffect, useRef, useState } from "react";
import { pdfToJpegs, type PageImage } from "@/lib/pdf-images";
import { waNumber } from "@/lib/phone";
import { Icon } from "./icons";
import { Sheet } from "./sheet";
import { WhatsAppIcon } from "./whatsapp-icon";
import { btnGhost } from "./ui";

type Format = "jpeg" | "pdf";
type To = { name: string; phone: string };
type Ready = { format: Format; files: File[]; pages: PageImage[]; to: To | null; preview?: string };

const save = (f: File) => {
  const url = URL.createObjectURL(f);
  const a = document.createElement("a");
  a.href = url;
  a.download = f.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
};
/** Phones and tablets have a share menu with WhatsApp in it; on a computer the chat is opened instead. */
const canShare = (files: File[]) => window.matchMedia("(pointer: coarse)").matches && !!navigator.canShare?.({ files });

/** Popup: send one of the portal's PDFs (`href`, an /api/pdf address) on WhatsApp as a JPEG picture or as the PDF. */
export function WhatsAppShareSheet({ href, open, onClose }: { href: string; open: boolean; onClose: () => void }) {
  const [busy, setBusy] = useState<Format | "">("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [ready, setReady] = useState<Ready | null>(null);
  const run = useRef(0);
  useEffect(() => {
    if (open) return;
    // closed: forget the files, and drop anything still being made
    run.current++;
    setBusy("");
    setErr("");
    setNote("");
    setReady(null);
  }, [open]);
  const preview = ready?.preview;
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  const native = async (files: File[]) => {
    try {
      await navigator.share({ files });
      onClose();
    } catch (e) {
      // closed the share menu: nothing to say. Took too long to prepare: the button below shares with a new tap.
      if ((e as Error).name !== "AbortError" && (e as Error).name !== "NotAllowedError") setErr("Could not open the share menu. Download the file and attach it in WhatsApp.");
    }
  };

  const pick = async (format: Format) => {
    if (busy) return;
    const n = ++run.current;
    setBusy(format);
    setErr("");
    setNote("");
    try {
      const res = await fetch(`${href}&share=1`, { cache: "no-store" });
      if (!res.ok) throw new Error((await res.text()) || "Could not make the file.");
      const name = decodeURIComponent(res.headers.get("Content-Disposition")?.match(/filename\*=UTF-8''([^;]+)/)?.[1] ?? "document.pdf");
      const head = res.headers.get("X-Share-To");
      const to = head ? (JSON.parse(decodeURIComponent(head)) as To) : null;
      const pdf = await res.blob();
      const pages = format === "jpeg" ? await pdfToJpegs(pdf, name) : [];
      const files = format === "jpeg" ? pages.map((p) => p.file) : [new File([pdf], name, { type: "application/pdf" })];
      if (n !== run.current) return;
      setReady({ format, files, pages, to, preview: pages[0] && URL.createObjectURL(pages[0].file) });
      setBusy("");
      if (canShare(files)) await native(files);
    } catch (e) {
      if (n !== run.current) return;
      setErr(e instanceof Error && e.message !== "Failed to fetch" ? e.message : "Could not reach the server. Check your connection and try again.");
      setBusy("");
    }
  };

  /** Computer: a single picture is copied, ready to paste in the chat; anything else is downloaded to attach. */
  const openChat = async (r: Ready, phone?: string) => {
    setErr("");
    let copied = false;
    if (r.pages.length === 1 && typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      const png = new Promise<Blob>((ok, no) => r.pages[0].canvas.toBlob((b) => (b ? ok(b) : no(new Error("no picture"))), "image/png"));
      copied = await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]).then(() => true, () => false);
    }
    if (!copied) r.files.forEach(save);
    setNote(copied ? "Picture copied. In the WhatsApp chat press Ctrl + V (paste), then Send." : `Saved in Downloads. In the WhatsApp chat attach ${r.files.length > 1 ? "the files" : r.files[0].name}, then Send.`);
    const n = waNumber(phone);
    window.open(n ? `https://wa.me/${n}` : "https://web.whatsapp.com/", "_blank", "noopener");
  };

  const choice = (f: Format, title: string, sub: string) => (
    <button type="button" disabled={!!busy} onClick={() => pick(f)} className="flex w-full items-center gap-3 rounded-xl border border-line bg-white px-4 py-3.5 text-left hover:bg-bg disabled:opacity-60">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-tint text-[12px] font-bold text-navy">{f === "jpeg" ? "JPEG" : "PDF"}</span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{busy === f ? "Preparing…" : title}</span>
        <span className="block text-[13px] text-mute">{sub}</span>
      </span>
      <Icon name="chevron" className="size-4 text-mute" />
    </button>
  );
  const waBtn = "inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-[10px] bg-[#128C4B] px-4 font-semibold text-white hover:bg-[#0f7a41]";
  return (
    <Sheet open={open} title="Share on WhatsApp" onClose={onClose}>
      {!ready ? (
        <div className="space-y-2.5">
          {choice("jpeg", "JPEG picture", "Opens in the chat like a photo")}
          {choice("pdf", "PDF file", "A document, best for printing")}
        </div>
      ) : (
        <div className="space-y-3">
          {ready.preview ? (
            // eslint-disable-next-line @next/next/no-img-element -- a picture made in the browser
            <img src={ready.preview} alt="First page" className="mx-auto max-h-[42vh] rounded-lg border border-line" />
          ) : null}
          <p className="text-center text-[13px] break-all text-mute">{ready.files.length > 1 ? `${ready.files.length} pictures, one for each page` : ready.files[0].name}</p>
          {canShare(ready.files) ? (
            <button type="button" className={waBtn} onClick={() => native(ready.files)}>
              <WhatsAppIcon className="size-5 [&_path]:fill-white" /> Send
            </button>
          ) : (
            <>
              {ready.to && (
                <button type="button" className={waBtn} onClick={() => openChat(ready, ready.to!.phone)}>
                  <WhatsAppIcon className="size-5 [&_path]:fill-white" /> Send to {ready.to.name} ({ready.to.phone})
                </button>
              )}
              <button type="button" className={ready.to ? `${btnGhost} w-full gap-2` : waBtn} onClick={() => openChat(ready)}>
                <WhatsAppIcon className={ready.to ? "size-5" : "size-5 [&_path]:fill-white"} /> {ready.to ? "Choose another chat" : "Open WhatsApp"}
              </button>
            </>
          )}
          <div className="flex gap-2">
            <button type="button" className={`${btnGhost} flex-1`} onClick={() => ready.files.forEach(save)}>Download {ready.format === "jpeg" ? "JPEG" : "PDF"}</button>
            <button type="button" className={`${btnGhost} flex-1`} onClick={() => (setReady(null), setErr(""), setNote(""))}>Change format</button>
          </div>
        </div>
      )}
      {note && <p role="status" className="mt-3 rounded-[10px] bg-green-50 px-3.5 py-2.5 text-sm text-good">{note}</p>}
      {err && <p role="alert" className="mt-3 rounded-[10px] bg-red-50 px-3.5 py-2.5 text-sm text-danger">{err}</p>}
    </Sheet>
  );
}

/** WhatsApp logo with a share arrow: opens the JPEG / PDF choice. `compact`: for table rows. */
export function WhatsAppShareButton({ href, compact = false }: { href: string; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Share on WhatsApp (JPEG or PDF)"
        aria-label="Share on WhatsApp"
        className={compact ? "no-print inline-flex items-center gap-1 rounded-md px-1 py-1 align-middle text-[#128C4B] hover:bg-green-50" : `no-print ${btnGhost} gap-1.5`}
      >
        <WhatsAppIcon className={compact ? "size-4" : "size-[18px]"} />
        {compact ? null : "WhatsApp"}
        {compact ? null : <Icon name="share" className="size-3.5" />}
      </button>
      <WhatsAppShareSheet href={href} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
