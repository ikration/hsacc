import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type Ref, type TouchEvent } from "react";
import { createPortal } from "react-dom";
import { cleanNum } from "./format";
import { Icon } from "./icons";

// ---------- Android back button: the most recently opened sheet/form handles it first ----------
const backStack: (() => void)[] = [];
export function runBack() {
  const top = backStack[backStack.length - 1];
  if (top) {
    top();
    return true;
  }
  return false;
}
export function useBack(active: boolean, handler: () => void) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!active) return;
    const fn = () => ref.current();
    backStack.push(fn);
    return () => {
      const i = backStack.lastIndexOf(fn);
      if (i >= 0) backStack.splice(i, 1);
    };
  }, [active]);
}

// ---------- Bottom sheet ----------
export function Sheet({ open, title, onClose, children, footer }: { open: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useBack(open, onClose);
  if (!open) return null;
  // on <body> so a sheet opened from inside another sheet (e.g. "+ Add" from the item list) sits on top of it
  return createPortal(
    <div className="overlay" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={22} />
          </button>
        </div>
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

// ---------- Confirm dialog and messages ----------
type ConfirmOpts = { title: string; text?: string; ok: string; cancel?: string; danger?: boolean };
type Ctx = { confirm: (o: ConfirmOpts) => Promise<boolean>; toast: (text: string, kind?: "ok" | "error") => void };
const UiCtx = createContext<Ctx>({ confirm: async () => false, toast: () => {} });
export const useUi = () => useContext(UiCtx);

export function UiProvider({ children }: { children: ReactNode }) {
  const [dlg, setDlg] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null);
  const [msg, setMsg] = useState<{ text: string; kind: "ok" | "error"; id: number } | null>(null);
  const confirm = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => setDlg({ ...o, resolve })), []);
  const toast = useCallback((text: string, kind: "ok" | "error" = "ok") => setMsg({ text, kind, id: Date.now() }), []);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), msg.kind === "error" ? 5000 : 3000);
    return () => clearTimeout(t);
  }, [msg]);
  const close = (v: boolean) => {
    dlg?.resolve(v);
    setDlg(null);
  };
  useBack(!!dlg, () => close(false));
  const value = useMemo(() => ({ confirm, toast }), [confirm, toast]);
  return (
    <UiCtx.Provider value={value}>
      {children}
      {dlg && (
        <div className="overlay center" onClick={() => close(false)}>
          <div className="dialog" role="alertdialog" onClick={(e) => e.stopPropagation()}>
            <h2>{dlg.title}</h2>
            {dlg.text && <p>{dlg.text}</p>}
            <div className="dialog-btns">
              <button type="button" className="btn ghost" onClick={() => close(false)}>
                {dlg.cancel ?? "Cancel"}
              </button>
              <button type="button" className={"btn " + (dlg.danger ? "danger" : "primary")} onClick={() => close(true)}>
                {dlg.ok}
              </button>
            </div>
          </div>
        </div>
      )}
      {msg && (
        <div key={msg.id} className={"toast " + msg.kind} role="status" onClick={() => setMsg(null)}>
          {msg.text}
        </div>
      )}
    </UiCtx.Provider>
  );
}

export const Spinner = ({ label }: { label?: string }) => (
  <div className="loading">
    <span className="spinner" aria-hidden />
    {label ?? "Loading…"}
  </div>
);

export const Empty = ({ title, text }: { title: string; text?: string }) => (
  <div className="empty">
    <div className="empty-title">{title}</div>
    {text && <div className="empty-text">{text}</div>}
  </div>
);

export function StatusChip({ status }: { status: string }) {
  const cls = status === "Paid" || status === "Saved" ? "good" : status === "Part paid" ? "warn" : status === "Cancelled" ? "muted" : "bad";
  return <span className={"chip " + cls}>{status}</span>;
}

/** Number box that opens the phone's number keyboard. */
export function NumInput(props: { value: string; onChange: (v: string) => void; placeholder?: string; id?: string; autoFocus?: boolean; label: string; inputRef?: Ref<HTMLInputElement>; onEnter?: () => void; done?: boolean }) {
  return (
    <input
      ref={props.inputRef}
      id={props.id}
      className="input num"
      type="text"
      inputMode="decimal"
      enterKeyHint={props.done ? "done" : "next"}
      autoComplete="off"
      aria-label={props.label}
      placeholder={props.placeholder ?? "0"}
      value={props.value}
      autoFocus={props.autoFocus}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => props.onChange(cleanNum(e.target.value))}
      onKeyDown={props.onEnter ? (e) => e.key === "Enter" && (e.preventDefault(), props.onEnter?.()) : undefined}
    />
  );
}

export function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

// ---------- Pull down to refresh ----------
const PULL_AT = 64; // how far (after damping) the list must be pulled to refresh

/** A scrolling area that refreshes when pulled down from the top, like most phone apps. */
export function PullScroll({ onRefresh, className, children }: { onRefresh: () => Promise<unknown> | void; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const start = useRef<{ y: number; x: number } | null>(null);
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  const onStart = (e: TouchEvent) => {
    if (busy || (ref.current?.scrollTop ?? 0) > 0) return;
    start.current = { y: e.touches[0].clientY, x: e.touches[0].clientX };
    setDragging(true);
  };
  const onMove = (e: TouchEvent) => {
    if (!start.current) return;
    const dy = e.touches[0].clientY - start.current.y;
    const dx = Math.abs(e.touches[0].clientX - start.current.x);
    if (dy <= 0 || (ref.current?.scrollTop ?? 0) > 0 || dx > dy) {
      if (pull) setPull(0);
      if (dy < 0) {
        start.current = null;
        setDragging(false);
      }
      return;
    }
    setPull(Math.min(110, dy * 0.45));
  };
  const onEnd = async () => {
    if (!start.current) return;
    start.current = null;
    setDragging(false);
    if (pull < PULL_AT) {
      setPull(0);
      return;
    }
    setBusy(true);
    setPull(PULL_AT);
    try {
      await onRefresh();
    } finally {
      setBusy(false);
      setPull(0);
    }
  };

  const shown = busy ? PULL_AT : pull;
  return (
    <div ref={ref} className={"scroll " + (className ?? "")} onTouchStart={onStart} onTouchMove={onMove} onTouchEnd={onEnd} onTouchCancel={onEnd}>
      <div className={"ptr" + (dragging ? "" : " settle")} style={{ height: shown }} aria-hidden={!busy}>
        {shown > 0 && (
          <span className={"ptr-dot" + (busy ? " spin" : "")} style={{ transform: busy ? undefined : `rotate(${pull * 4}deg)`, opacity: Math.min(1, pull / PULL_AT + (busy ? 1 : 0)) }}>
            <Icon name="refresh" size={20} stroke={2.2} />
          </span>
        )}
      </div>
      {busy && <span className="sr-only" role="status">Refreshing</span>}
      {children}
    </div>
  );
}
