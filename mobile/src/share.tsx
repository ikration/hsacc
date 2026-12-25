// Share on WhatsApp: every entry, ledger and report can be sent as a JPEG picture or as a PDF.
// The portal makes the PDF; the phone turns its pages into pictures (WhatsAppPlugin.java).
import { useEffect, useRef, useState } from "react";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { Icon, WhatsAppIcon } from "./icons";
import { fetchPdf, type PdfQuery } from "./pdf";
import { waNumber } from "./phone";
import { nice } from "./format";
import { Sheet, useUi } from "./ui";

type AppKind = "personal" | "business";
interface WhatsAppPlugin {
  apps(): Promise<Record<AppKind, boolean>>;
  prepare(o: { filename: string; base64: string; format: "jpeg" | "pdf" }): Promise<{ files: string[] }>;
  share(o: { files: string[]; app: AppKind | "any"; phone?: string }): Promise<void>;
}
const WhatsApp = registerPlugin<WhatsAppPlugin>("WhatsApp");

const APP_KEY = "hs_wa_app";
const readApp = (): AppKind => {
  try {
    return localStorage.getItem(APP_KEY) === "business" ? "business" : "personal";
  } catch {
    return "personal";
  }
};

/**
 * Asks JPEG or PDF, then opens WhatsApp (target "whatsapp") or the phone's share menu ("any").
 * An entry or statement of a party with a number goes to that party's chat unless "Choose in WhatsApp" is picked.
 */
export function ShareSheet({ q, title, target, open, onClose }: { q: PdfQuery; title: string; target: "whatsapp" | "any"; open: boolean; onClose: () => void }) {
  const ui = useUi();
  const [busy, setBusy] = useState<"" | "jpeg" | "pdf">("");
  const [doc, setDoc] = useState<Awaited<ReturnType<typeof fetchPdf>> | null>(null);
  const [err, setErr] = useState("");
  const [apps, setApps] = useState<Record<AppKind, boolean> | null>(null);
  const [app, setApp] = useState<AppKind>(readApp);
  const [direct, setDirect] = useState(true);
  const wa = target === "whatsapp";
  const loading = useRef<ReturnType<typeof fetchPdf> | null>(null);
  const run = useRef(0);
  const key = JSON.stringify(q);

  // the document is fetched as soon as the sheet opens, so the party's number shows and sharing is quick
  useEffect(() => {
    if (!open) return;
    const n = ++run.current;
    setErr("");
    setBusy("");
    setDoc(null);
    setDirect(true);
    const p = (loading.current = fetchPdf(JSON.parse(key) as PdfQuery));
    p.then(
      (d) => n === run.current && setDoc(d),
      (e) => n === run.current && setErr((e as Error).message),
    );
    if (Capacitor.getPlatform() === "android") WhatsApp.apps().then(setApps, () => setApps(null));
    return () => {
      run.current++;
    };
  }, [open, key]);

  const phone = waNumber(doc?.to?.phone);
  const both = !!apps?.personal && !!apps?.business;
  const useApp: AppKind = both ? app : apps?.business ? "business" : "personal";
  const send = async (format: "jpeg" | "pdf") => {
    if (busy) return;
    const n = run.current;
    setBusy(format);
    setErr("");
    try {
      if (err || !loading.current) loading.current = fetchPdf(q);
      const d = await loading.current;
      const { files } = await WhatsApp.prepare({ filename: d.filename, base64: d.base64, format });
      if (n !== run.current) return; // closed meanwhile
      const none = apps && !apps.personal && !apps.business;
      const to = waNumber(d.to?.phone);
      if (wa && none) ui.toast("WhatsApp is not installed on this phone. Choose another app.");
      await WhatsApp.share({ files, app: wa && !none ? useApp : "any", ...(wa && direct && to ? { phone: to } : {}) });
      onClose();
    } catch (e) {
      if (n === run.current) setErr((e as Error).message || "Could not share it.");
    } finally {
      if (n === run.current) setBusy("");
    }
  };
  const pickApp = (a: AppKind) => {
    setApp(a);
    try {
      localStorage.setItem(APP_KEY, a);
    } catch {
      /* storage off: it just isn't remembered */
    }
  };

  const choice = (f: "jpeg" | "pdf", name: string, sub: string) => (
    <button type="button" className="share-opt" disabled={!!busy} onClick={() => send(f)}>
      <span className="share-ext">{f === "jpeg" ? "JPEG" : "PDF"}</span>
      <span className="grow">
        <b>{busy === f ? "Preparing…" : name}</b>
        <small>{sub}</small>
      </span>
      <Icon name="chevron" size={18} />
    </button>
  );
  return (
    <Sheet open={open} title={wa ? "Share on WhatsApp" : "Share"} onClose={onClose}>
      <p className="hint" style={{ marginTop: 0 }}>{title}</p>
      {wa && both && (
        <div className="seg share-seg" role="group" aria-label="Which WhatsApp">
          <button type="button" className={app === "personal" ? "on" : ""} onClick={() => pickApp("personal")}>WhatsApp</button>
          <button type="button" className={app === "business" ? "on" : ""} onClick={() => pickApp("business")}>WhatsApp Business</button>
        </div>
      )}
      {wa && phone && doc?.to && (
        <div className="share-to" role="group" aria-label="Send to">
          <button type="button" className={"chip-btn" + (direct ? " on" : "")} aria-pressed={direct} onClick={() => setDirect(true)}>
            {nice(doc.to.name)} · {doc.to.phone}
          </button>
          <button type="button" className={"chip-btn" + (direct ? "" : " on")} aria-pressed={!direct} onClick={() => setDirect(false)}>
            Choose in WhatsApp
          </button>
        </div>
      )}
      {choice("jpeg", "JPEG picture", "Opens in the chat like a photo")}
      {choice("pdf", "PDF file", "A document, best for printing")}
      {err && <div className="error-box" role="alert">{err}</div>}
    </Sheet>
  );
}

/** The WhatsApp button in a screen's top bar. */
export function WhatsAppButton({ q, title }: { q: PdfQuery; title: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="icon-btn wa-top" aria-label="Share on WhatsApp" onClick={() => setOpen(true)}>
        <WhatsAppIcon size={23} />
        <Icon name="share" size={15} />
      </button>
      <ShareSheet q={q} title={title} target="whatsapp" open={open} onClose={() => setOpen(false)} />
    </>
  );
}
