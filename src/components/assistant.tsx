"use client";
// The AI shop assistant in the portal: a floating button that opens a small conversation panel with
// a microphone and a text box. Everything goes through /api/mobile/assistant on our own server; the
// Gemini key never reaches the browser. Entries the assistant prepares are shown as a preview with
// Confirm / Edit / Cancel and are saved only when Confirm is tapped (or the user says yes).
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { micError, micSupported, startRecording, type RecorderHandle } from "@/lib/ai/recorder";

type Preview = { title: string; fields: [string, string][]; lines?: { name: string; qty: string; rate: string; amount: string }[]; totals?: [string, string][]; notes?: string[] };
type Draft = { id: number; kind: string; preview: Preview; sensitive: boolean; state: "open" | "saving" | "saved" | "failed" | "cancelled" | "replaced"; reference?: string | null; voucherId?: number | null; message?: string };
type ChatTable = { head: string; columns: { label: string; num?: boolean }[]; rows: string[][]; show?: number; more?: number };
type Msg = { id: number; role: "user" | "assistant"; text: string; voice?: boolean; error?: boolean; draft?: Draft; choices?: string[]; picked?: string; table?: ChatTable; brief?: string };
type ChatSummary = { id: string; title: string; at: string; messages: number };
type SavedChat = { id: string; messages: { role: "user" | "assistant"; text: string; voice?: boolean; at: string; draft?: Draft; table?: ChatTable; brief?: string; choices?: string[] }[]; choices: string[] };
type TurnReply = { heard: string; reply: string; speak: string; language: "en-IN" | "hi-IN"; draft: Omit<Draft, "state"> | null; saved: { draftId: number; status: string; reference: string | null; voucherId: number | null; message: string } | null; discarded: number | null; choices?: string[]; table?: ChatTable | null; brief?: string };
type Result = { draftId: number; status: string; reference: string | null; voucherId: number | null; message: string };

const newId = () => (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/[^A-Za-z0-9-]/g, "");
const SPEAK_KEY = "hs_ai_speak";
const VOICE_KEY = "hs_ai_voice";
// the chat that was open, so it is still there when Shop Agent is opened again (it is kept on the server)
const CONV_KEY = "hs_ai_conv";
const langFor = (t: string) => (/[ऀ-ॿ]/.test(t) ? "hi-IN" : "en-IN");
const whenText = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

async function getJson<T>(path: string): Promise<T> {
  const r = await fetch("/api/mobile/assistant" + path, { cache: "no-store" });
  const data = await r.json().catch(() => ({ error: null }));
  if (!r.ok) throw new Error(errorWords(data.error, r.status));
  return data as T;
}
const LINK: Record<string, string> = { sale: "/sales/", dayend: "/sales/", purchase: "/purchases/", receipt: "/money/", payment: "/money/", expense: "/expenses/", transfer: "/accounts/transfer/", adjustment: "/stock/adjust/", "party-new": "/parties/", "party-update": "/parties/", item: "/stock/products/" };

/**
 * The error text of a failed answer. Our server sends { error: "words" }; the hosting platform itself
 * (Vercel) can answer { error: { code, message } } when a request runs too long or is too big, which
 * used to show up as "[object Object]".
 */
function errorWords(error: unknown, status: number): string {
  if (typeof error === "string" && error.trim()) return error;
  const code = error && typeof error === "object" ? String((error as { code?: unknown }).code ?? "") : "";
  if (status === 504 || /TIMEOUT/i.test(code)) return "The server took too long to answer. Please try again.";
  if (status === 413 || /TOO_LARGE/i.test(code)) return "That was too long to send. Please try a shorter message.";
  return `Server error (${status}). Please try again.`;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 70000);
  try {
    const r = await fetch("/api/mobile/assistant" + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctrl.signal });
    const data = await r.json().catch(() => ({ error: null }));
    if (!r.ok) throw new Error(errorWords(data.error, r.status));
    return data as T;
  } catch (e) {
    if ((e as Error).name === "AbortError") throw new Error("The assistant took too long. Please try again.");
    if (e instanceof TypeError) throw new Error("Could not reach the server. Check the internet and try again.");
    throw e;
  } finally {
    clearTimeout(t);
  }
}

function speakOut(text: string, lang: string) {
  if (typeof window === "undefined" || !window.speechSynthesis || !text) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  const v = window.speechSynthesis.getVoices().find((x) => x.lang.replace("_", "-") === lang) ?? window.speechSynthesis.getVoices().find((x) => x.lang.startsWith(lang.slice(0, 2)));
  if (v) u.voice = v;
  window.speechSynthesis.speak(u);
}

/** Shop Agent: the AI assistant's animated button in the header (top right). */
export function AgentButton({ onClick, label }: { onClick: () => void; label?: boolean }) {
  return (
    <button type="button" onClick={onClick} aria-label="Shop Agent: ask about the shop" title="Shop Agent" className={`no-print agent-btn ${label ? "labelled" : ""}`}>
      <span className="agent-orb" aria-hidden>
        <SparkIcon />
      </span>
      {label && <span className="agent-name">Shop Agent</span>}
    </button>
  );
}

export function SparkIcon({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden>
      <path d="M11 3.5c.5 3.9 2.6 6 6.5 6.5-3.9.5-6 2.6-6.5 6.5-.5-3.9-2.6-6-6.5-6.5 3.9-.5 6-2.6 6.5-6.5Z" fill="#fff" />
      <path d="M18 14.5c.25 1.9 1.1 2.75 3 3-1.9.25-2.75 1.1-3 3-.25-1.9-1.1-2.75-3-3 1.9-.25 2.75-1.1 3-3Z" fill="#fff" opacity=".85" />
    </svg>
  );
}

export function AssistantPanel({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [conv, setConv] = useState("");
  const [chats, setChats] = useState<ChatSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [level, setLevel] = useState(0);
  const [speak, setSpeak] = useState(true);
  const [ready, setReady] = useState<boolean | null>(null);
  // voice messages need AI: the server says when it is off, and the mic is hidden then
  const [voiceOn, setVoiceOn] = useState(true);
  const rec = useRef<RecorderHandle | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const savedAny = useRef(false);
  const seq = useRef(0);

  useEffect(() => {
    setSpeak(localStorage.getItem(SPEAK_KEY) !== "0");
    setVoiceOn(localStorage.getItem(VOICE_KEY) !== "0");
    const last = localStorage.getItem(CONV_KEY);
    if (last) loadChat(last);
    else setConv(newId());
    fetch("/api/mobile/assistant").then((r) => r.json()).then((d) => { setReady(!!d.ready); setVoiceOn(d.voice !== false); localStorage.setItem(VOICE_KEY, d.voice === false ? "0" : "1"); }).catch(() => setReady(null));
    const k = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", k);
    return () => {
      window.removeEventListener("keydown", k);
      rec.current?.cancel();
      window.speechSynthesis?.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [msgs, busy, listening]);

  useEffect(() => {
    if (conv) localStorage.setItem(CONV_KEY, conv);
  }, [conv]);

  // a past chat comes back from the server, in order, with its entries and any open question
  async function loadChat(id: string) {
    setLoading(true);
    setConv(id);
    try {
      const c = await getJson<SavedChat>(`/history?id=${encodeURIComponent(id)}`);
      seq.current = 0;
      const list: Msg[] = c.messages.map((m, i) => {
        const next = c.messages[i + 1];
        const picked = m.choices && next?.role === "user" ? m.choices.find((x) => x.toLowerCase() === next.text.trim().toLowerCase()) : undefined;
        return { id: ++seq.current, role: m.role, text: m.text, voice: m.voice, draft: m.draft, table: m.table, brief: m.brief, choices: m.choices, picked };
      });
      const lastMsg = list[list.length - 1];
      if (lastMsg?.role === "assistant" && c.choices.length) lastMsg.choices = c.choices;
      setMsgs(list);
    } catch {
      setMsgs([]);
    } finally {
      setLoading(false);
    }
  }
  const showHistory = async () => {
    window.speechSynthesis?.cancel();
    setChats([]);
    try {
      setChats((await getJson<{ chats: ChatSummary[] }>("/history")).chats);
    } catch (e) {
      setChats(null);
      add({ role: "assistant", text: (e as Error).message, error: true });
    }
  };

  const close = () => {
    rec.current?.cancel();
    window.speechSynthesis?.cancel();
    if (savedAny.current) router.refresh();
    onClose();
  };

  const add = (m: Omit<Msg, "id">) => {
    const id = ++seq.current;
    setMsgs((x) => [...x, { ...m, id }]);
    return id;
  };
  const patchDraft = useCallback((draftId: number, p: Partial<Draft>) => setMsgs((x) => x.map((m) => (m.draft?.id === draftId ? { ...m, draft: { ...m.draft, ...p } } : m))), []);

  const send = async (body: { text?: string; audio?: { mimeType: string; data: string } }) => {
    if (busy) return;
    window.speechSynthesis?.cancel();
    const history = msgs.filter((m) => !m.error && m.text).slice(-12).map((m) => ({ role: m.role, text: m.text.slice(0, 2000) }));
    const userId = add({ role: "user", text: body.text ?? "", voice: !!body.audio });
    setBusy(true);
    try {
      const r = await post<TurnReply>("", { conversationId: conv, history, ...body });
      setMsgs((x) => {
        let out = x.map((m) => (m.id === userId ? { ...m, text: r.heard || m.text || "(voice)" } : m));
        if (r.draft) out = out.map((m) => (m.draft && m.draft.state === "open" ? { ...m, draft: { ...m.draft, state: "replaced" as const } } : m));
        if (r.discarded) out = out.map((m) => (m.draft?.id === r.discarded ? { ...m, draft: { ...m.draft!, state: "cancelled" as const } } : m));
        if (r.saved) out = out.map((m) => (m.draft?.id === r.saved!.draftId ? { ...m, draft: { ...m.draft!, ...stateOf(r.saved!) } } : m));
        return [...out, { id: ++seq.current, role: "assistant", text: r.reply, draft: r.draft ? { ...r.draft, state: "open" } : undefined, choices: r.choices?.length ? r.choices : undefined, table: r.table ?? undefined, brief: r.table ? r.brief : undefined }];
      });
      setReady(true);
      if (r.saved?.status === "SAVED") savedAny.current = true;
      if (speak) speakOut(r.speak || r.reply, r.language);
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
    if (!micSupported()) return add({ role: "assistant", text: "This browser can't record. Please type instead.", error: true });
    window.speechSynthesis?.cancel();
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
      const r = await post<Result>("/confirm", { draftId: d.id });
      patchDraft(d.id, stateOf(r));
      if (r.status === "SAVED") {
        savedAny.current = true;
        if (speak) speakOut(r.message, "en-IN");
      }
    } catch (e) {
      patchDraft(d.id, { state: "failed", message: `Not saved: ${(e as Error).message}` });
    }
  };
  const cancel = async (d: Draft) => {
    patchDraft(d.id, { state: "cancelled" });
    await post<Result>("/discard", { draftId: d.id }).catch(() => {});
  };
  const edit = () => {
    setText("");
    input.current?.focus();
    input.current?.setAttribute("placeholder", "Say or type what to change…");
  };
  const restart = () => {
    rec.current?.cancel();
    window.speechSynthesis?.cancel();
    setMsgs([]);
    setChats(null);
    setConv(newId());
  };

  return (
    <div className="no-print hs-fade fixed inset-0 z-50 bg-black/30 md:bg-transparent md:pointer-events-none" onClick={close}>
      <div
        role="dialog"
        aria-label="Shop Agent"
        onClick={(e) => e.stopPropagation()}
        className="hs-sheet pointer-events-auto absolute inset-x-0 bottom-0 flex h-[92dvh] flex-col rounded-t-2xl bg-white shadow-xl md:inset-x-auto md:right-6 md:bottom-6 md:h-[min(640px,calc(100vh-48px))] md:w-[400px] md:rounded-2xl md:border md:border-line"
      >
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <span className="isolate"><span className="agent-orb small" aria-hidden><SparkIcon size={16} /></span></span>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold">Shop Agent</div>
            <div className="text-xs text-mute">{voiceOn ? "Speak or type" : "Type"} in English, Hindi or Hinglish</div>
          </div>
          <button type="button" onClick={() => { const v = !speak; setSpeak(v); localStorage.setItem(SPEAK_KEY, v ? "1" : "0"); if (!v) window.speechSynthesis?.cancel(); }} title={speak ? "Voice replies on" : "Voice replies off"} aria-label={speak ? "Turn voice replies off" : "Turn voice replies on"} className={`flex size-9 items-center justify-center rounded-lg ${speak ? "text-navy" : "text-[#98a2b3]"} hover:bg-bg`}>
            <SpeakerIcon off={!speak} className="size-5" />
          </button>
          <button type="button" onClick={showHistory} disabled={busy} title="Past chats" aria-label="Past chats" className="flex size-9 items-center justify-center rounded-lg text-navy hover:bg-bg disabled:text-[#c3cad5]">
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M3.5 12a8.5 8.5 0 1 0 2.5-6M3.5 4v4h4" />
              <path d="M12 7.5V12l3 2" />
            </svg>
          </button>
          <button type="button" onClick={restart} disabled={!msgs.length || busy} title="New chat" aria-label="New chat" className="flex size-9 items-center justify-center rounded-lg text-navy hover:bg-bg disabled:text-[#c3cad5] disabled:hover:bg-transparent">
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M20 12.5V18a2 2 0 0 1-2 2H8l-4 3v-5" />
              <path d="M4 16V6a2 2 0 0 1 2-2h6.5" />
              <path d="M18 2.5v7M14.5 6h7" />
            </svg>
          </button>
          <button type="button" onClick={close} aria-label="Close" className="flex size-9 items-center justify-center rounded-lg text-mute hover:bg-bg">
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
          {ready === false && <div className="rounded-xl bg-[#fff6e5] px-3 py-2.5 text-[13.5px] text-[#9a5b00]">The assistant is not set up yet: the owner needs to add GEMINI_API_KEY in the hosting settings (Vercel → Settings → Environment Variables) and redeploy.</div>}
          {chats && (
            <div className="rounded-xl border border-line bg-white p-2">
              <div className="flex items-center justify-between px-2 pb-1.5">
                <span className="text-[14px] font-semibold">Past chats</span>
                <button type="button" onClick={() => setChats(null)} className="rounded-md px-2 py-1 text-[13px] text-mute hover:bg-bg">Close</button>
              </div>
              {!chats.length ? (
                <p className="px-2 pb-2 text-[13px] text-mute">No past chats yet.</p>
              ) : (
                <div className="max-h-[55dvh] divide-y divide-line overflow-y-auto">
                  {chats.map((c) => (
                    <button key={c.id} type="button" onClick={() => { setChats(null); loadChat(c.id); }} className={`block w-full rounded-lg px-2 py-2 text-left hover:bg-bg ${c.id === conv ? "bg-bg" : ""}`}>
                      <span className="block truncate text-[14px]">{c.title}</span>
                      <span className="block text-[12px] text-mute">{whenText(c.at)} · {c.messages} message{c.messages === 1 ? "" : "s"}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {loading && <div className="text-[13.5px] text-mute">Loading your chat…</div>}
          {msgs.length === 0 && !loading && (
            <div className="pt-6 text-center">
              <div className="mb-4 flex justify-center isolate"><span className="agent-orb big" aria-hidden><SparkIcon size={32} /></span></div>
              <div className="text-[15px] font-semibold">{voiceOn ? "Tap the mic and speak" : "Type your question"}</div>
              <p className="mx-auto mt-1 max-w-[300px] text-[13.5px] text-mute">{voiceOn ? "I prepare the entry and show it to you. Nothing is saved until you confirm." : "Sales, balances, stock, expenses: answered straight from your books. An entry is saved only when you confirm."}</p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {["How much did we sell today?", "Who has the biggest receivable?", ...(voiceOn ? [] : ["Low stock", "Is mahine ka profit"]), "Rahul ko 2 Commander bag diye, 850 each, cash"].map((s) => (
                  <button key={s} type="button" onClick={() => send({ text: s })} className="rounded-full border border-line px-3 py-1.5 text-[13px] text-[#344054] hover:bg-bg">{s}</button>
                ))}
              </div>
            </div>
          )}
          {msgs.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className="flex items-end justify-end gap-1">
                {m.text && <Listen text={m.text} />}
                <div className="max-w-[85%] rounded-2xl rounded-br-md bg-navy px-3.5 py-2 text-[14.5px] text-white">
                  {m.voice && <MicIcon className="mr-1 inline size-3.5 align-[-2px] opacity-80" />}
                  {m.text || <span className="opacity-80">Voice message…</span>}
                </div>
              </div>
            ) : (
              <div key={m.id} className="space-y-2">
                <div className="flex items-end gap-1">
                  {m.table ? (
                    <div className="w-full rounded-2xl rounded-bl-md bg-bg px-2 pb-1.5 pt-1.5">
                      <div className="mb-1 flex items-start gap-1">
                        <span className="min-w-0 flex-1 whitespace-pre-line pl-0.5 pt-1 text-[14px] font-semibold">{m.brief || m.table.head}</span>
                        <Listen text={m.brief || m.table.head} />
                      </div>
                      <DataTable t={m.table} />
                    </div>
                  ) : (
                    <div className={`max-w-[88%] whitespace-pre-line rounded-2xl rounded-bl-md px-3 py-1.5 text-[14px] leading-snug ${m.error ? "bg-[#fef3f2] text-[#b42318]" : "bg-bg"}`}>{m.text}</div>
                  )}
                  {!m.error && !m.table && <Listen text={m.text} />}
                </div>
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
          {busy && <div className="flex items-center gap-2 text-[13.5px] text-mute"><Dots /> <WaitWords /></div>}
          <div ref={end} />
        </div>

        <div className="border-t border-line p-3 pb-[max(12px,env(safe-area-inset-bottom))]">
          {listening ? (
            <button type="button" onClick={mic} className="flex w-full items-center gap-3 rounded-xl bg-tint px-3 py-3 text-left">
              <span className="relative flex size-11 shrink-0 items-center justify-center rounded-full bg-[#b42318] text-white">
                <span className="absolute inset-0 rounded-full bg-[#b42318]/30" style={{ transform: `scale(${1 + level * 0.6})`, transition: "transform 80ms" }} />
                <span className="relative size-3.5 rounded-sm bg-white" />
              </span>
              <span>
                <span className="block text-[14.5px] font-semibold text-navy">Listening…</span>
                <span className="block text-[12.5px] text-mute">Tap to stop. It stops by itself when you pause.</span>
              </span>
            </button>
          ) : (
            <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); const t = text.trim(); if (t) { setText(""); input.current?.setAttribute("placeholder", "Type a message…"); send({ text: t }); } }}>
              <input ref={input} value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a message…" maxLength={2000} className="h-11 min-w-0 flex-1 rounded-full border border-line bg-white px-4 outline-none focus:border-navy" />
              {text.trim() || !voiceOn ? (
                <button type="submit" disabled={busy || !text.trim()} className="flex size-11 shrink-0 items-center justify-center rounded-full bg-navy text-white disabled:opacity-50" aria-label="Send">
                  <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14m-6-6 6 6-6 6" /></svg>
                </button>
              ) : (
                <button type="button" onClick={mic} disabled={busy} className="flex size-11 shrink-0 items-center justify-center rounded-full bg-navy text-white disabled:opacity-50" aria-label="Speak">
                  <MicIcon className="size-5" />
                </button>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

const stateOf = (r: Result): Partial<Draft> => ({ state: r.status === "SAVED" ? "saved" : r.status === "SAVING" ? "saving" : r.status === "CANCELLED" ? "cancelled" : "failed", reference: r.reference, voucherId: r.voucherId, message: r.message });

function DraftCard({ d, onConfirm, onEdit, onCancel }: { d: Draft; onConfirm: () => void; onEdit: () => void; onCancel: () => void }) {
  const p = d.preview;
  const dim = d.state === "replaced" || d.state === "cancelled";
  return (
    <div className={`rounded-xl border ${d.state === "saved" ? "border-[#15803d]/40" : "border-line"} bg-white ${dim ? "opacity-55" : ""}`}>
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
        <div className="text-[14px] font-semibold">{p.title}</div>
        <span className={`text-[12px] font-semibold ${d.state === "saved" ? "text-good" : d.state === "failed" ? "text-danger" : "text-mute"}`}>
          {{ open: "Not saved yet", saving: "Saving…", saved: "Saved", failed: "Not saved", cancelled: "Discarded", replaced: "Replaced" }[d.state]}
        </span>
      </div>
      <div className="space-y-1 px-3 py-2 text-[13.5px]">
        {p.fields.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3"><span className="text-mute">{k}</span><span className="text-right font-medium">{v}</span></div>
        ))}
        {p.lines && p.lines.length > 0 && (
          <div className="mt-1.5 divide-y divide-line border-y border-line">
            {p.lines.map((l, i) => (
              <div key={i} className="flex items-baseline justify-between gap-2 py-1.5">
                <span className="min-w-0"><span className="font-medium">{l.name}</span><span className="block text-[12.5px] text-mute">{l.qty}{l.rate ? ` × ${l.rate}` : ""}</span></span>
                <span className="num font-medium">{l.amount}</span>
              </div>
            ))}
          </div>
        )}
        {p.totals?.map(([k, v]) => (
          <div key={k} className={`flex justify-between gap-3 ${k === "Total" ? "pt-1 text-[15px] font-semibold" : ""}`}><span className={k === "Total" ? "" : "text-mute"}>{k}</span><span className="num text-right">{v}</span></div>
        ))}
        {p.notes?.map((n) => <div key={n} className="rounded-lg bg-[#fff6e5] px-2.5 py-1.5 text-[12.5px] text-[#9a5b00]">{n}</div>)}
        {d.message && d.state !== "open" && <div className={`text-[13px] font-medium ${d.state === "saved" ? "text-good" : d.state === "failed" ? "text-danger" : "text-mute"}`}>{d.message}</div>}
        {d.state === "saved" && d.voucherId && LINK[d.kind] && <a href={LINK[d.kind] + d.voucherId} className="inline-block text-[13px] font-semibold text-navy">Open {d.reference} →</a>}
      </div>
      {(d.state === "open" || d.state === "failed" || d.state === "saving") && (
        <div className="flex gap-2 border-t border-line p-2">
          <button type="button" onClick={onConfirm} disabled={d.state === "saving"} className="h-10 flex-1 rounded-lg bg-navy text-[14px] font-semibold text-white disabled:opacity-60">{d.state === "saving" ? "Saving…" : d.state === "failed" ? "Try again" : "Confirm"}</button>
          <button type="button" onClick={onEdit} disabled={d.state === "saving"} className="h-10 rounded-lg border border-line px-3.5 text-[14px] font-semibold">Edit</button>
          <button type="button" onClick={onCancel} disabled={d.state === "saving"} className="h-10 rounded-lg border border-line px-3.5 text-[14px] font-semibold text-mute">Cancel</button>
        </div>
      )}
      {d.sensitive && d.state === "open" && <div className="px-3 pb-2 text-[12px] text-mute">Sensitive change: only the Confirm button saves it.</div>}
    </div>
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
    <div className="overflow-x-auto rounded-lg bg-white">
      <table className="w-full border-collapse text-[12.5px] tabular-nums">
        <thead>
          <tr className="border-b border-line">
            {ranked && <th className="w-px" aria-label="Rank" />}
            {t.columns.map((c, i) => (
              <th key={i} className={`whitespace-nowrap px-1.5 pb-1 pt-1.5 text-[11px] font-semibold text-mute ${c.num ? "text-right" : "text-left"}`}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-line last:border-0 even:bg-[#fafbfc]">
              {ranked && <td className="w-px pl-2 text-[11px] text-mute">{i + 1}</td>}
              {r.map((v, j) => (
                <td key={j} className={`px-1.5 py-1 ${t.columns[j]?.num ? "whitespace-nowrap text-right" : j === 0 ? "min-w-[80px] font-medium leading-tight" : "whitespace-nowrap"}`}>{v}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {hidden > 0 && (
        <button type="button" onClick={() => setOpen(true)} className="w-full border-t border-line px-2 py-1.5 text-[12.5px] font-semibold text-navy hover:bg-bg">
          Show {hidden} more ⌄
        </button>
      )}
      {!folded && t.more ? <div className="border-t border-line px-2 py-1 text-[11.5px] text-mute">{t.more} more not shown: ask about fewer items, a group or a shorter period</div> : null}
      {open && t.show ? (
        <button type="button" onClick={() => setOpen(false)} className="w-full border-t border-line px-2 py-1.5 text-[12.5px] font-semibold text-navy hover:bg-bg">
          Show less ⌃
        </button>
      ) : null}
    </div>
  );
}

/** Answers to the agent's question: tap one to send it. Once answered, the pick stays marked. */
function Choices({ options, picked, open, onPick }: { options: string[]; picked?: string; open: boolean; onPick: (c: string) => void }) {
  if (!open && !picked) return null;
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Pick an answer">
      {options.map((c) => (
        <button
          key={c}
          type="button"
          disabled={!open}
          onClick={() => onPick(c)}
          className={`rounded-full border-[1.5px] px-3 py-1 text-[13px] font-semibold ${open ? "border-navy bg-white text-navy hover:bg-navy hover:text-white" : c === picked ? "border-navy bg-navy text-white" : "border-line text-mute"}`}
        >
          {c === picked ? "✓ " : ""}
          {c}
        </button>
      ))}
    </div>
  );
}

function Listen({ text }: { text: string }) {
  if (!text) return null;
  return (
    <button type="button" onClick={() => speakOut(text.replace(/[*_#•]/g, " "), langFor(text))} title="Listen" aria-label="Listen to this message" className="flex size-7 shrink-0 items-center justify-center rounded-full text-mute hover:bg-bg hover:text-navy">
      <SpeakerIcon className="size-4" />
    </button>
  );
}

const Dots = () => (
  <span className="inline-flex gap-1">
    {[0, 1, 2].map((i) => <span key={i} className="hs-pulse size-1.5 rounded-full bg-mute" style={{ animationDelay: `${i * 150}ms` }} />)}
  </span>
);

export function MicIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Zm-7 9a7 7 0 0 0 14 0M12 19v2" />
    </svg>
  );
}
function SpeakerIcon({ className, off }: { className?: string; off?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
      {off ? <path d="m16 9.5 5 5m0-5-5 5" /> : <path d="M16 9a4 4 0 0 1 0 6m2.5-8.5a7.5 7.5 0 0 1 0 11" />}
    </svg>
  );
}
