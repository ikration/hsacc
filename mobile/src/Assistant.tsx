// The AI shop assistant in the app: tap the mic, speak (English, Hindi or Hinglish) or type. The
// server (/api/mobile/assistant) talks to Gemini; the key never comes to the phone. Entries are shown
// as a preview with Confirm / Edit / Cancel and saved only when Confirm is tapped (or you say yes).
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { TextToSpeech } from "@capacitor-community/text-to-speech";
import { api, type Me } from "./api";
import { Icon } from "./icons";
import { useBack } from "./ui";
import { micError, micSupported, startRecording, type RecorderHandle } from "./recorder";

type Preview = { title: string; fields: [string, string][]; lines?: { name: string; qty: string; rate: string; amount: string }[]; totals?: [string, string][]; notes?: string[] };
type DraftState = "open" | "saving" | "saved" | "failed" | "cancelled" | "replaced";
type Draft = { id: number; kind: string; preview: Preview; sensitive: boolean; state: DraftState; reference?: string | null; message?: string };
type Msg = { id: number; role: "user" | "assistant"; text: string; voice?: boolean; error?: boolean; draft?: Draft };
type Result = { draftId: number; status: string; reference: string | null; voucherId: number | null; message: string };
type TurnReply = { heard: string; reply: string; speak: string; language: "en-IN" | "hi-IN"; draft: Omit<Draft, "state"> | null; saved: Result | null; discarded: number | null };

const newId = () => (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/[^A-Za-z0-9-]/g, "");
const SPEAK_KEY = "hs_ai_speak";
const STATE_TEXT: Record<DraftState, string> = { open: "Not saved yet", saving: "Saving…", saved: "Saved", failed: "Not saved", cancelled: "Discarded", replaced: "Replaced" };
const stateOf = (r: Result): Partial<Draft> => ({ state: r.status === "SAVED" ? "saved" : r.status === "SAVING" ? "saving" : r.status === "CANCELLED" ? "cancelled" : "failed", reference: r.reference, message: r.message });

async function say(text: string, lang: string) {
  if (!text) return;
  try {
    await TextToSpeech.stop().catch(() => {});
    await TextToSpeech.speak({ text, lang, rate: 1.0 });
  } catch {
    // no speech engine for this language on the phone: the reply is on screen anyway
    if (lang !== "en-IN") TextToSpeech.speak({ text, lang: "en-IN" }).catch(() => {});
  }
}
const hush = () => TextToSpeech.stop().catch(() => {});

export function Assistant({ me, open, onClose, onSaved }: { me: Me; open: boolean; onClose: () => void; onSaved: () => void }) {
  const [conv, setConv] = useState(newId);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [hint, setHint] = useState("Type a message…");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [level, setLevel] = useState(0);
  const [speak, setSpeak] = useState(() => localStorage.getItem(SPEAK_KEY) !== "0");
  const [ready, setReady] = useState<boolean | null>(null);
  const rec = useRef<RecorderHandle | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  const close = () => {
    rec.current?.cancel();
    hush();
    onClose();
  };
  useBack(open, close);

  useEffect(() => {
    if (!open || ready !== null) return;
    api<{ ready: boolean }>("/assistant").then((d) => setReady(d.ready)).catch((e) => (e as { status?: number }).status === 404 && setReady(false));
  }, [open, ready]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [msgs, busy, listening]);

  const add = (m: Omit<Msg, "id">) => {
    const id = ++seq.current;
    setMsgs((x) => [...x, { ...m, id }]);
    return id;
  };
  const patchDraft = useCallback((id: number, p: Partial<Draft>) => setMsgs((x) => x.map((m) => (m.draft?.id === id ? { ...m, draft: { ...m.draft, ...p } } : m))), []);

  const send = async (body: { text?: string; audio?: { mimeType: string; data: string } }) => {
    if (busy) return;
    hush();
    const history = msgs.filter((m) => !m.error && m.text).slice(-12).map((m) => ({ role: m.role, text: m.text.slice(0, 2000) }));
    const userId = add({ role: "user", text: body.text ?? "", voice: !!body.audio });
    setBusy(true);
    try {
      const r = await api<TurnReply>("/assistant", { method: "POST", body: { conversationId: conv, history, ...body }, timeoutMs: 70000 });
      setMsgs((x) => {
        let out = x.map((m) => (m.id === userId ? { ...m, text: r.heard || m.text || "(voice)" } : m));
        if (r.draft) out = out.map((m) => (m.draft && m.draft.state === "open" ? { ...m, draft: { ...m.draft, state: "replaced" as const } } : m));
        if (r.discarded) out = out.map((m) => (m.draft?.id === r.discarded ? { ...m, draft: { ...m.draft!, state: "cancelled" as const } } : m));
        if (r.saved) out = out.map((m) => (m.draft?.id === r.saved!.draftId ? { ...m, draft: { ...m.draft!, ...stateOf(r.saved!) } } : m));
        return [...out, { id: ++seq.current, role: "assistant", text: r.reply, draft: r.draft ? { ...r.draft, state: "open" } : undefined }];
      });
      if (r.saved?.status === "SAVED") onSaved();
      if (speak) say(r.speak || r.reply, r.language);
    } catch (e) {
      setMsgs((x) => x.map((m) => (m.id === userId && !m.text ? { ...m, text: "(voice)" } : m)));
      add({ role: "assistant", text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };

  const mic = async () => {
    if (listening) return rec.current?.stop();
    if (busy) return;
    if (!micSupported()) return add({ role: "assistant", text: "This phone can't record here. Please type instead.", error: true });
    hush();
    try {
      const { handle, done } = await startRecording(setLevel);
      rec.current = handle;
      setListening(true);
      const r = await done;
      rec.current = null;
      setListening(false);
      if (r) await send({ audio: { mimeType: r.mimeType, data: r.data } });
    } catch (e) {
      setListening(false);
      add({ role: "assistant", text: micError(e), error: true });
    }
  };

  const confirm = async (d: Draft) => {
    if (d.state !== "open" && d.state !== "failed") return;
    patchDraft(d.id, { state: "saving" });
    try {
      const r = await api<Result>("/assistant/confirm", { method: "POST", body: { draftId: d.id } });
      patchDraft(d.id, stateOf(r));
      if (r.status === "SAVED") {
        onSaved();
        if (speak) say(r.message, "en-IN");
      }
    } catch (e) {
      patchDraft(d.id, { state: "failed", message: `Not saved: ${(e as Error).message}` });
    }
  };
  const cancel = (d: Draft) => {
    patchDraft(d.id, { state: "cancelled" });
    api("/assistant/discard", { method: "POST", body: { draftId: d.id } }).catch(() => {});
  };
  const edit = () => {
    setHint("Say or type what to change…");
    input.current?.focus();
  };
  const restart = () => {
    rec.current?.cancel();
    hush();
    setMsgs([]);
    setConv(newId());
  };

  if (!open) return null;
  return (
    <div className="ai-screen" role="dialog" aria-label="Shop Agent">
      <header className="ai-head">
        <button type="button" className="icon-btn" aria-label="Close" onClick={close}>
          <Icon name="back" size={24} />
        </button>
        <div className="ai-title">
          <b>Shop Agent</b>
          <small>English, Hindi or Hinglish</small>
        </div>
        <button type="button" className={"icon-btn" + (speak ? " on" : "")} aria-label={speak ? "Turn voice replies off" : "Turn voice replies on"} onClick={() => { const v = !speak; setSpeak(v); localStorage.setItem(SPEAK_KEY, v ? "1" : "0"); if (!v) hush(); }}>
          <SpeakerIcon off={!speak} />
        </button>
        {msgs.length > 0 && <button type="button" className="ai-new" onClick={restart}>New</button>}
      </header>

      <div className="ai-body">
        {ready === false && <div className="ai-warn">The assistant is not set up yet. The owner needs to add GEMINI_API_KEY in the portal's hosting settings (Vercel → Settings → Environment Variables) and redeploy.</div>}
        {msgs.length === 0 && (
          <div className="ai-empty">
            <div className="ai-empty-mic"><span className="agent-orb big" aria-hidden><SparkIcon /></span></div>
            <b>Tap the mic and speak</b>
            <p>I'll prepare the entry and show it to you. Nothing is saved until you confirm.</p>
            <div className="ai-chips">
              {["Aaj kitni sale hui?", "Who has the biggest receivable?", me.user.role === "VIEWER" ? "Cash balance kitna hai?" : "Rahul ko 2 Commander bag diye, 850 each, cash"].map((s) => (
                <button key={s} type="button" onClick={() => send({ text: s })}>{s}</button>
              ))}
            </div>
          </div>
        )}
        {msgs.map((m) =>
          m.role === "user" ? (
            <div key={m.id} className="ai-row me">
              <div className="ai-bubble me">
                {m.voice && <MicIcon size={13} />} {m.text || <i>Voice message…</i>}
              </div>
            </div>
          ) : (
            <div key={m.id} className="ai-row">
              <div className={"ai-bubble" + (m.error ? " err" : "")}>{m.text}</div>
              {m.draft && <DraftCard d={m.draft} onConfirm={() => confirm(m.draft!)} onEdit={edit} onCancel={() => cancel(m.draft!)} />}
            </div>
          ),
        )}
        {busy && (
          <div className="ai-busy">
            <span className="ai-dots"><i /><i /><i /></span> Understanding…
          </div>
        )}
        <div ref={end} />
      </div>

      <div className="ai-foot">
        {listening ? (
          <button type="button" className="ai-listening" onClick={mic}>
            <span className="ai-rec" style={{ boxShadow: `0 0 0 ${4 + level * 14}px rgba(180, 35, 24, .18)` }}>
              <span />
            </span>
            <span>
              <b>Listening…</b>
              <small>Tap to stop. It stops by itself when you pause.</small>
            </span>
          </button>
        ) : (
          <form className="ai-input" onSubmit={(e) => { e.preventDefault(); const t = text.trim(); if (t) { setText(""); setHint("Type a message…"); send({ text: t }); } }}>
            <input ref={input} value={text} onChange={(e) => setText(e.target.value)} placeholder={hint} maxLength={2000} enterKeyHint="send" />
            {text.trim() ? (
              <button type="submit" className="ai-round" disabled={busy} aria-label="Send"><Icon name="chevron" size={22} /></button>
            ) : (
              <button type="button" className="ai-round big" disabled={busy} onClick={mic} aria-label="Speak"><MicIcon size={26} /></button>
            )}
          </form>
        )}
      </div>
    </div>
  );
}

function DraftCard({ d, onConfirm, onEdit, onCancel }: { d: Draft; onConfirm: () => void; onEdit: () => void; onCancel: () => void }) {
  const p = d.preview;
  return (
    <div className={"ai-card " + d.state}>
      <div className="ai-card-head">
        <b>{p.title}</b>
        <span>{STATE_TEXT[d.state]}</span>
      </div>
      <div className="ai-card-body">
        {p.fields.map(([k, v]) => (
          <div key={k} className="ai-kv"><span>{k}</span><b>{v}</b></div>
        ))}
        {p.lines && p.lines.length > 0 && (
          <div className="ai-lines">
            {p.lines.map((l, i) => (
              <div key={i}>
                <span><b>{l.name}</b><small>{l.qty}{l.rate ? ` × ${l.rate}` : ""}</small></span>
                <b className="num">{l.amount}</b>
              </div>
            ))}
          </div>
        )}
        {p.totals?.map(([k, v]) => (
          <div key={k} className={"ai-kv" + (k === "Total" ? " total" : "")}><span>{k}</span><b>{v}</b></div>
        ))}
        {p.notes?.map((n) => <div key={n} className="ai-note">{n}</div>)}
        {d.message && d.state !== "open" && <div className={"ai-msg " + d.state}>{d.message}</div>}
      </div>
      {(d.state === "open" || d.state === "failed" || d.state === "saving") && (
        <div className="ai-card-btns">
          <button type="button" className="btn primary" disabled={d.state === "saving"} onClick={onConfirm}>{d.state === "saving" ? "Saving…" : d.state === "failed" ? "Try again" : "Confirm"}</button>
          <button type="button" className="btn" disabled={d.state === "saving"} onClick={onEdit}>Edit</button>
          <button type="button" className="btn ghost" disabled={d.state === "saving"} onClick={onCancel}>Cancel</button>
        </div>
      )}
      {d.sensitive && d.state === "open" && <div className="ai-sens">Sensitive change: only the Confirm button saves it.</div>}
    </div>
  );
}

export function MicIcon({ size = 22 }: { size?: number }) {
  return (
    <svg className="ico" viewBox="0 0 24 24" width={size} height={size} aria-hidden>
      <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Zm-7 9a7 7 0 0 0 14 0M12 19v2" />
    </svg>
  );
}
function SpeakerIcon({ off }: { off?: boolean }) {
  return (
    <svg className="ico" viewBox="0 0 24 24" width={22} height={22} aria-hidden>
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
      <path d={off ? "m16 9.5 5 5m0-5-5 5" : "M16 9a4 4 0 0 1 0 6m2.5-8.5a7.5 7.5 0 0 1 0 11"} />
    </svg>
  );
}

// ---------- Shop Agent button (header, beside Refresh) ----------
// Opens the assistant from any tab's header. The App provides `open` through this context.
export const AgentCtx = createContext<() => void>(() => {});

/** The animated Shop Agent orb. `label` shows the name next to it (Home header, where there is room). */
export function AgentButton({ label }: { label?: boolean }) {
  const open = useContext(AgentCtx);
  return (
    <button type="button" className={"agent-btn" + (label ? " labelled" : "")} aria-label="Shop Agent: AI assistant (speak or type)" title="Shop Agent" onClick={open}>
      <span className="agent-orb" aria-hidden>
        <SparkIcon />
      </span>
      {label && <span className="agent-name">Shop Agent</span>}
    </button>
  );
}

export function SparkIcon() {
  return (
    <svg viewBox="0 0 24 24" width={20} height={20} aria-hidden>
      <path d="M11 3.5c.5 3.9 2.6 6 6.5 6.5-3.9.5-6 2.6-6.5 6.5-.5-3.9-2.6-6-6.5-6.5 3.9-.5 6-2.6 6.5-6.5Z" fill="#fff" />
      <path d="M18 14.5c.25 1.9 1.1 2.75 3 3-1.9.25-2.75 1.1-3 3-.25-1.9-1.1-2.75-3-3 1.9-.25 2.75-1.1 3-3Z" fill="#fff" opacity=".85" />
    </svg>
  );
}
