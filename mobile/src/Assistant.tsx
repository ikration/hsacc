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
/** A voice note as sent: its length, a small waveform drawn from the loudness while recording, and the audio to play back (kept in memory only). */
type VoiceNote = { seconds: number; bars: number[]; src: string };
type ChatTable = { head: string; columns: { label: string; num?: boolean }[]; rows: string[][]; show?: number; more?: number };
type Msg = { id: number; role: "user" | "assistant"; text: string; voice?: VoiceNote; heardVoice?: boolean; error?: boolean; draft?: Draft; choices?: string[]; picked?: string; table?: ChatTable; brief?: string };
type ChatSummary = { id: string; title: string; at: string; messages: number };
type SavedChat = { id: string; messages: { role: "user" | "assistant"; text: string; voice?: boolean; at: string; draft?: Omit<Draft, "state"> & { state: DraftState }; table?: ChatTable; brief?: string; choices?: string[] }[]; choices: string[] };
type Result = { draftId: number; status: string; reference: string | null; voucherId: number | null; message: string };
type TurnReply = { heard: string; reply: string; speak: string; language: "en-IN" | "hi-IN"; draft: Omit<Draft, "state"> | null; saved: Result | null; discarded: number | null; choices?: string[]; table?: ChatTable | null; brief?: string };

const newId = () => (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/[^A-Za-z0-9-]/g, "");
const SPEAK_KEY = "hs_ai_speak";
const VOICE_KEY = "hs_ai_voice";
// the chat that was open, so it is still there when Shop Agent is opened again
const CONV_KEY = "hs_ai_conv";
const langFor = (t: string) => (/[ऀ-ॿ]/.test(t) ? "hi-IN" : "en-IN");
const whenText = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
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
  const [conv, setConv] = useState(() => localStorage.getItem(CONV_KEY) || newId());
  const [chats, setChats] = useState<ChatSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const loaded = useRef<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [hint, setHint] = useState("Type a message…");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [level, setLevel] = useState(0);
  const [speak, setSpeak] = useState(() => localStorage.getItem(SPEAK_KEY) !== "0");
  const [ready, setReady] = useState<boolean | null>(null);
  // voice messages need AI: the server says when it is off (older servers don't say: on)
  const [voiceOn, setVoiceOn] = useState(() => localStorage.getItem(VOICE_KEY) !== "0");
  const rec = useRef<RecorderHandle | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  const levels = useRef<number[]>([]);
  const [recStart, setRecStart] = useState(0);
  const [, tick] = useState(0);

  const close = () => {
    rec.current?.cancel();
    hush();
    onClose();
  };
  useBack(open, close);

  // asked again every time Shop Agent opens, so a key added later is picked up without restarting the app
  useEffect(() => {
    if (!open) return;
    api<{ ready: boolean; voice?: boolean }>("/assistant").then((d) => { setReady(d.ready); setVoiceOn(d.voice !== false); localStorage.setItem(VOICE_KEY, d.voice === false ? "0" : "1"); }).catch((e) => (e as { status?: number }).status === 404 && setReady(false));
  }, [open]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [msgs, busy, listening]);
  useEffect(() => localStorage.setItem(CONV_KEY, conv), [conv]);

  // the chat comes back from the server (every message is kept there), on this phone or any other
  const loadChat = useCallback(async (id: string) => {
    setLoading(true);
    try {
      const c = await api<SavedChat>(`/assistant/history?id=${encodeURIComponent(id)}`);
      seq.current = 0;
      const list: Msg[] = c.messages.map((m, i) => {
        const next = c.messages[i + 1];
        const picked = m.choices && next?.role === "user" ? m.choices.find((x) => x.toLowerCase() === next.text.trim().toLowerCase()) : undefined;
        return { id: ++seq.current, role: m.role, text: m.text, heardVoice: m.voice, draft: m.draft, table: m.table, brief: m.brief, choices: m.choices, picked };
      });
      const last = list[list.length - 1];
      if (last?.role === "assistant" && c.choices.length) last.choices = c.choices;
      setMsgs(list);
      setConv(id);
      loaded.current = id;
    } catch {
      // offline or not found: start empty, the next message still goes to this chat
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (open && loaded.current !== conv && !msgs.length) loadChat(conv);
  }, [open, conv, msgs.length, loadChat]);
  const showHistory = async () => {
    hush();
    setChats([]);
    try {
      setChats((await api<{ chats: ChatSummary[] }>("/assistant/history")).chats);
    } catch (e) {
      setChats(null);
      add({ role: "assistant", text: (e as Error).message, error: true });
    }
  };

  const add = (m: Omit<Msg, "id">) => {
    const id = ++seq.current;
    setMsgs((x) => [...x, { ...m, id }]);
    return id;
  };
  const patchDraft = useCallback((id: number, p: Partial<Draft>) => setMsgs((x) => x.map((m) => (m.draft?.id === id ? { ...m, draft: { ...m.draft, ...p } } : m))), []);

  // the recording timer (the loudness updates alone may pause while it's quiet)
  useEffect(() => {
    if (!listening) return;
    const t = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [listening]);

  const send = async (body: { text?: string; audio?: { mimeType: string; data: string } }, voice?: VoiceNote) => {
    if (busy) return;
    hush();
    const history = msgs.filter((m) => !m.error && m.text).slice(-12).map((m) => ({ role: m.role, text: m.text.slice(0, 2000) }));
    const userId = add({ role: "user", text: body.text ?? "", voice });
    setBusy(true);
    try {
      const r = await api<TurnReply>("/assistant", { method: "POST", body: { conversationId: conv, history, ...body }, timeoutMs: 70000 });
      setMsgs((x) => {
        let out = x.map((m) => (m.id === userId ? { ...m, text: r.heard || m.text } : m));
        if (r.draft) out = out.map((m) => (m.draft && m.draft.state === "open" ? { ...m, draft: { ...m.draft, state: "replaced" as const } } : m));
        if (r.discarded) out = out.map((m) => (m.draft?.id === r.discarded ? { ...m, draft: { ...m.draft!, state: "cancelled" as const } } : m));
        if (r.saved) out = out.map((m) => (m.draft?.id === r.saved!.draftId ? { ...m, draft: { ...m.draft!, ...stateOf(r.saved!) } } : m));
        return [...out, { id: ++seq.current, role: "assistant", text: r.reply, draft: r.draft ? { ...r.draft, state: "open" } : undefined, choices: r.choices?.length ? r.choices : undefined, table: r.table ?? undefined, brief: r.table ? r.brief : undefined }];
      });
      loaded.current = conv;
      setReady(true);
      if (r.saved?.status === "SAVED") onSaved();
      if (speak) say(r.speak || r.reply, r.language);
    } catch (e) {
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
      levels.current = [];
      const { handle, done } = await startRecording((l) => {
        setLevel(l);
        if (l || levels.current.length) levels.current.push(l);
      });
      rec.current = handle;
      setRecStart(Date.now());
      setListening(true);
      const r = await done;
      rec.current = null;
      setListening(false);
      if (r) await send({ audio: { mimeType: r.mimeType, data: r.data } }, { seconds: Math.max(1, r.seconds), bars: squash(levels.current, 28), src: `data:${r.mimeType};base64,${r.data}` });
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
    const id = newId();
    loaded.current = id;
    setConv(id);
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
        <button type="button" className="icon-btn" aria-label="Past chats" title="Past chats" disabled={busy} onClick={showHistory}>
          <HistoryIcon />
        </button>
        <button type="button" className="icon-btn ai-new" aria-label="New chat" title="New chat" disabled={!msgs.length || busy} onClick={restart}>
          <NewChatIcon />
        </button>
      </header>

      <div className="ai-body">
        {ready === false && <div className="ai-warn">The assistant is not set up yet. The owner needs to add GEMINI_API_KEY in the portal's hosting settings (Vercel → Settings → Environment Variables) and redeploy.</div>}
        {chats && (
          <div className="ai-history">
            <div className="ai-history-head">
              <b>Past chats</b>
              <button type="button" className="btn ghost" onClick={() => setChats(null)}>Close</button>
            </div>
            {!chats.length ? (
              <p className="muted">No past chats yet.</p>
            ) : (
              chats.map((c) => (
                <button key={c.id} type="button" className={"ai-history-row" + (c.id === conv ? " on" : "")} onClick={() => { setChats(null); setMsgs([]); loadChat(c.id); }}>
                  <span>{c.title}</span>
                  <small>{whenText(c.at)} · {c.messages} message{c.messages === 1 ? "" : "s"}</small>
                </button>
              ))
            )}
          </div>
        )}
        {loading && <div className="ai-busy">Loading your chat…</div>}
        {msgs.length === 0 && !loading && (
          <div className="ai-empty">
            <div className="ai-empty-mic"><span className="agent-orb big" aria-hidden><SparkIcon /></span></div>
            <b>{voiceOn ? "Tap the mic and speak" : "Type your question"}</b>
            <p>{voiceOn ? "I'll prepare the entry and show it to you. Nothing is saved until you confirm." : "Sales, balances, stock, expenses: answered straight from your books. An entry is saved only when you confirm."}</p>
            <div className="ai-chips">
              {["Aaj kitni sale hui?", ...(voiceOn ? ["Who has the biggest receivable?"] : ["Kis kis ka udhaar baaki hai?", "Kam stock dikhao", "Is mahine ka profit"]), me.user.role === "VIEWER" ? "Cash balance kitna hai?" : "Rahul ko 2 Commander bag diye, 850 each, cash"].map((s) => (
                <button key={s} type="button" onClick={() => send({ text: s })}>{s}</button>
              ))}
            </div>
          </div>
        )}
        {msgs.map((m) =>
          m.role === "user" ? (
            <div key={m.id} className="ai-row me">
              {m.voice ? (
                <div className="ai-bubble me voice">
                  <VoicePlayer v={m.voice} />
                  {m.text ? <div className="ai-heard">{m.text}</div> : busy && msgs[msgs.length - 1]?.id === m.id && <div className="ai-heard wait">Listening to your voice note…</div>}
                </div>
              ) : (
                <div className="ai-bubble-line me">
                  <Listen text={m.text} />
                  <div className="ai-bubble me">{m.heardVoice ? <><MicIcon size={14} /> </> : null}{m.text}</div>
                </div>
              )}
            </div>
          ) : (
            <div key={m.id} className="ai-row">
              {m.table ? (
                <div className="ai-bubble ai-tcard">
                  <div className="ai-thead">
                    <span>{m.brief || m.table.head}</span>
                    <Listen text={m.brief || m.table.head} />
                  </div>
                  <DataTable t={m.table} />
                </div>
              ) : (
                <div className="ai-bubble-line">
                  <div className={"ai-bubble" + (m.error ? " err" : "")}>{m.text}</div>
                  {!m.error && <Listen text={m.text} />}
                </div>
              )}
              {m.draft && <DraftCard d={m.draft} onConfirm={() => confirm(m.draft!)} onEdit={edit} onCancel={() => cancel(m.draft!)} />}
              {m.choices && (
                <Choices
                  options={m.choices}
                  picked={m.picked}
                  open={!busy && !m.picked && m.id === msgs[msgs.length - 1]?.id}
                  onPick={(c) => {
                    setMsgs((x) => x.map((y) => (y.id === m.id ? { ...y, picked: c } : y)));
                    send({ text: c });
                  }}
                />
              )}
            </div>
          ),
        )}
        {busy && (
          <div className="ai-busy">
            <span className="ai-dots"><i /><i /><i /></span> <WaitWords />
          </div>
        )}
        <div ref={end} />
      </div>

      <div className="ai-foot">
        {listening ? (
          <div className="ai-recbar">
            <button type="button" className="ai-rec-x" aria-label="Cancel voice note" onClick={() => rec.current?.cancel()}>
              <TrashIcon />
            </button>
            <div className="ai-rec-mid">
              <div className="ai-rec-top">
                <span className="ai-rec-dot" />
                <b className="num">{clock((Date.now() - recStart) / 1000)}</b>
                <span className="ai-rec-live" aria-hidden>
                  {liveBars(levels.current, level).map((h, i) => (
                    <i key={i} style={{ height: `${Math.round(3 + h * 21)}px` }} />
                  ))}
                </span>
              </div>
              <small>Speak now · sends when you pause</small>
            </div>
            <button type="button" className="ai-round big" aria-label="Send voice note" onClick={() => rec.current?.stop()}>
              <SendIcon />
            </button>
          </div>
        ) : (
          <form className="ai-input" onSubmit={(e) => { e.preventDefault(); const t = text.trim(); if (t) { setText(""); setHint("Type a message…"); send({ text: t }); } }}>
            <input ref={input} value={text} onChange={(e) => setText(e.target.value)} placeholder={hint} maxLength={2000} enterKeyHint="send" />
            {text.trim() || !voiceOn ? (
              <button type="submit" className="ai-round" disabled={busy || !text.trim()} aria-label="Send"><Icon name="chevron" size={22} /></button>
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

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Loudness samples squeezed (or stretched) into n bars, scaled so the loudest is full height. */
function squash(xs: number[], n: number) {
  if (!xs.length) return Array(n).fill(0.15);
  const out = Array.from({ length: n }, (_, i) => {
    const a = Math.floor((i * xs.length) / n);
    const b = Math.max(a + 1, Math.floor(((i + 1) * xs.length) / n));
    return Math.max(...xs.slice(a, b));
  });
  const top = Math.max(...out, 0.05);
  return out.map((v) => Math.max(0.12, v / top));
}

/** The last few loudness values, newest on the right, for the recording bar. */
function liveBars(xs: number[], now: number) {
  const n = 24;
  const tail = xs.slice(-(n - 1)).concat(now);
  return Array(Math.max(0, n - tail.length)).fill(0).concat(tail);
}

/** A sent voice note: play / pause, its waveform filling in as it plays, and its length. */
function VoicePlayer({ v }: { v: VoiceNote }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  useEffect(() => () => audio.current?.pause(), []);
  const toggle = () => {
    if (!audio.current) {
      const a = new Audio(v.src);
      a.ontimeupdate = () => setAt(a.currentTime);
      a.onended = () => (setPlaying(false), setAt(0));
      a.onpause = () => setPlaying(false);
      a.onplay = () => setPlaying(true);
      audio.current = a;
    }
    if (playing) audio.current.pause();
    else {
      hush();
      audio.current.play().catch(() => setPlaying(false));
    }
  };
  const done = playing || at ? at / v.seconds : 0;
  return (
    <div className="ai-voice">
      <button type="button" className="ai-play" aria-label={playing ? "Pause voice note" : "Play voice note"} onClick={toggle}>
        <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden>
          {playing ? <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" /> : <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.2-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z" fill="currentColor" />}
        </svg>
      </button>
      <span className="ai-wave" aria-hidden>
        {v.bars.map((h, i) => (
          <i key={i} className={i / v.bars.length < done ? "on" : ""} style={{ height: `${Math.round(4 + h * 18)}px` }} />
        ))}
      </span>
      <span className="ai-dur num">{clock(playing || at ? at : v.seconds)}</span>
    </div>
  );
}

/** The small speaker beside a message: reads that message out loud. */
/** A list answer as a compact table: name first, figures right-aligned, at most ten rows. */
function DataTable({ t }: { t: ChatTable }) {
  const [open, setOpen] = useState(false);
  if (!t.rows.length) return null;
  const ranked = t.rows.length > 2;
  const folded = !!t.show && !open;
  const rows = folded ? t.rows.slice(0, t.show) : t.rows;
  const hidden = t.rows.length - rows.length;
  return (
    <div className="ai-twrap">
      <table className="ai-table">
        <thead>
          <tr>
            {ranked && <th className="rk" aria-label="Rank" />}
            {t.columns.map((c, i) => (
              <th key={i} className={c.num ? "n" : undefined}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {ranked && <td className="rk">{i + 1}</td>}
              {r.map((v, j) => (
                <td key={j} className={t.columns[j]?.num ? "n" : j === 0 ? "nm" : undefined}>{v}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {hidden > 0 && (
        <button type="button" className="ai-tmore btn" onClick={() => setOpen(true)}>
          Show {hidden} more <span aria-hidden>⌄</span>
        </button>
      )}
      {!folded && t.more ? <div className="ai-tmore">{t.more} more not shown: ask about fewer items, a group or a shorter period</div> : null}
      {open && t.show ? (
        <button type="button" className="ai-tmore btn" onClick={() => setOpen(false)}>
          Show less <span aria-hidden>⌃</span>
        </button>
      ) : null}
    </div>
  );
}

/** Answers to the agent's question: tap one to send it. Once answered, the pick stays marked. */
function Choices({ options, picked, open, onPick }: { options: string[]; picked?: string; open: boolean; onPick: (c: string) => void }) {
  if (!open && !picked) return null;
  return (
    <div className={"ai-choices" + (open ? "" : " done")} role="group" aria-label="Pick an answer">
      {options.map((c) => (
        <button key={c} type="button" disabled={!open} className={c === picked ? "on" : undefined} onClick={() => onPick(c)}>
          {c === picked && <span aria-hidden>✓ </span>}
          {c}
        </button>
      ))}
    </div>
  );
}

function Listen({ text }: { text: string }) {
  if (!text) return null;
  return (
    <button type="button" className="ai-listen" aria-label="Listen to this message" title="Listen" onClick={() => say(text.replace(/[*_#•]/g, " "), langFor(text))}>
      <svg viewBox="0 0 24 24" width={16} height={16} aria-hidden>
        <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" />
        <path d="M16 9a4 4 0 0 1 0 6m2.5-8.5a7.5 7.5 0 0 1 0 11" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    </button>
  );
}

function HistoryIcon() {
  return (
    <svg className="ico" viewBox="0 0 24 24" width={22} height={22} aria-hidden>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.5-6M3.5 4v4h4" />
      <path d="M12 7.5V12l3 2" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg className="ico" viewBox="0 0 24 24" width={22} height={22} aria-hidden>
      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg viewBox="0 0 24 24" width={24} height={24} aria-hidden>
      <path d="M3.4 20.4 21 12 3.4 3.6l-.1 6.5L15 12 3.3 13.9z" fill="currentColor" />
    </svg>
  );
}

export function MicIcon({ size = 22 }: { size?: number }) {
  return (
    <svg className="ico" viewBox="0 0 24 24" width={size} height={size} aria-hidden>
      <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Zm-7 9a7 7 0 0 0 14 0M12 19v2" />
    </svg>
  );
}
function NewChatIcon() {
  return (
    <svg className="ico" viewBox="0 0 24 24" width={23} height={23} aria-hidden>
      <path d="M20 12.5V18a2 2 0 0 1-2 2H8l-4 3v-5" />
      <path d="M4 16V6a2 2 0 0 1 2-2h6.5" />
      <path d="M18 2.5v7M14.5 6h7" />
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

// shown one after another while the answer is on its way
const WAIT_WORDS = ["Understanding…", "Checking your books…", "Finding the records…", "Working it out…", "Almost ready…"];

/** The waiting line: the words change every 1.5 s until the answer arrives. */
function WaitWords() {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((x) => (x + 1) % WAIT_WORDS.length), 1500);
    return () => clearInterval(t);
  }, []);
  return WAIT_WORDS[i];
}
