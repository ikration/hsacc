// PDFs in the app: the portal makes the branded PDF (/api/mobile/pdf, same documents as the
// portal), the app saves it to the phone's Downloads folder, opens it in the PDF viewer, or shares it.
import { useState } from "react";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { api } from "./api";
import { Icon, WhatsAppIcon } from "./icons";
import { ShareSheet } from "./share";
import { useUi } from "./ui";

type Saved = { uri: string; folder: string; filename: string };
interface PdfFilesPlugin {
  save(o: { filename: string; base64: string }): Promise<Saved>;
  open(o: { uri: string }): Promise<void>;
}
const PdfFiles = registerPlugin<PdfFilesPlugin>("PdfFiles");

/** Query string for /api/mobile/pdf, e.g. { doc: "voucher", id: 12 }. */
export type PdfQuery = Record<string, string | number | undefined | null>;
const qs = (q: PdfQuery) => new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)])).toString();

/** to: the party the document is about, with their number (portals from app 1.0.34). */
export async function fetchPdf(q: PdfQuery) {
  try {
    return await api<{ filename: string; base64: string; to?: { name: string; phone: string } | null }>(`/pdf?${qs(q)}`, { timeoutMs: 90000 });
  } catch (e) {
    if ((e as { status?: number }).status === 404 && !/not found/i.test((e as Error).message)) throw new Error("PDF downloads need the latest portal update.");
    throw e;
  }
}

/** Saves into Downloads/HusainiShop (Android 10+) and returns where; falls back to the app's cache. */
async function saveToPhone(filename: string, base64: string): Promise<Saved> {
  if (Capacitor.getPlatform() === "android") {
    try {
      return await PdfFiles.save({ filename, base64 });
    } catch {
      /* an older app shell without the plugin: keep a copy in the cache instead */
    }
  }
  const f = await Filesystem.writeFile({ path: filename, data: base64, directory: Directory.Cache });
  return { uri: f.uri, folder: "", filename };
}

async function shareFile(filename: string, base64: string, title: string) {
  const f = await Filesystem.writeFile({ path: filename, data: base64, directory: Directory.Cache });
  await Share.share({ title: filename.replace(/\.pdf$/, ""), text: title, files: [f.uri], dialogTitle: "Share PDF" });
}

/** WhatsApp (asks JPEG or PDF), Download PDF, View PDF and Share for one document. `compact`: one row of small buttons. */
export function PdfActions({ q, title, compact = false }: { q: PdfQuery; title: string; compact?: boolean }) {
  const ui = useUi();
  const [busy, setBusy] = useState<"" | "download" | "view">("");
  const [share, setShare] = useState<"" | "whatsapp" | "any">("");
  const run = async (what: "download" | "view") => {
    if (busy) return;
    setBusy(what);
    try {
      const r = await fetchPdf(q);
      const saved = await saveToPhone(r.filename, r.base64);
      if (what === "download") {
        if (saved.folder) {
          const view = await ui.confirm({ title: "PDF ready", text: `${saved.filename} is saved in ${saved.folder}.`, ok: "Open PDF", cancel: "Done" });
          if (view) await openSaved(saved, r.base64, title);
        } else {
          // no Downloads folder on this device: offer the share sheet to save it
          ui.toast("PDF ready. Choose where to save it.");
          await shareFile(r.filename, r.base64, title);
        }
      } else await openSaved(saved, r.base64, title);
    } catch (e) {
      const m = (e as Error).message || "Could not make the PDF.";
      if (!/cancel/i.test(m)) ui.toast(m, "error");
    } finally {
      setBusy("");
    }
  };
  const openSaved = async (saved: Saved, base64: string, t: string) => {
    try {
      await PdfFiles.open({ uri: saved.uri });
    } catch {
      // no PDF viewer (or not on Android): the share sheet lets the user pick an app to open it
      await shareFile(saved.filename, base64, t);
    }
  };
  const label = (what: typeof busy, text: string) => (busy === what ? "Making PDF…" : text);
  return (
    <div className={"pdf-actions" + (compact ? " compact" : "")}>
      <button type="button" className="btn small wa-btn" disabled={!!busy} onClick={() => setShare("whatsapp")}>
        <WhatsAppIcon size={19} /> Share on WhatsApp <Icon name="share" size={15} />
      </button>
      <button type="button" className="btn ghost small" disabled={!!busy} onClick={() => run("download")}>
        <Icon name="download" size={17} /> {label("download", compact ? "Download" : "Download PDF")}
      </button>
      <button type="button" className="btn ghost small" disabled={!!busy} onClick={() => run("view")}>
        <Icon name="reports" size={17} /> {label("view", compact ? "View" : "View PDF")}
      </button>
      <button type="button" className="btn ghost small" disabled={!!busy} onClick={() => setShare("any")}>
        <Icon name="share" size={17} /> Share
      </button>
      <ShareSheet q={q} title={title} target={share || "any"} open={!!share} onClose={() => setShare("")} />
    </div>
  );
}
