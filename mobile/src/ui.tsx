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
/** action: a button on the message (e.g. "New sale"), so a saved entry needs no popup to close. */
type ToastAction = { label: string; run: () => void };
type Ctx = { confirm: (o: ConfirmOpts) => Promise<boolean>; toast: (text: string, kind?: "ok" | "error", action?: ToastAction) => void };
const UiCtx = createContext<Ctx>({ confirm: async () => false, toast: () => {} });
export const useUi = () => useContext(UiCtx);

export function UiProvider({ children }: { children: ReactNode }) {
  const [dlg, setDlg] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null);
  const [msg, setMsg] = useState<{ text: string; kind: "ok" | "error"; id: number; action?: ToastAction } | null>(null);
  const confirm = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => setDlg({ ...o, resolve })), []);
  const toast = useCallback((text: string, kind: "ok" | "error" = "ok", action?: ToastAction) => setMsg({ text, kind, id: Date.now(), action }), []);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), msg.kind === "error" || msg.action ? 5000 : 3000);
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
        <div key={msg.id} className={"toast " + msg.kind + (msg.action ? " has-action" : "")} role="status" onClick={() => setMsg(null)}>
          <span>{msg.text}</span>
          {msg.action && (
            <button
              type="button"
              className="toast-btn"
              onClick={(e) => {
                e.stopPropagation();
                setMsg(null);
                msg.action!.run();
              }}
            >
              {msg.action.label}
            </button>
          )}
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

/** Payment status in the words used across the app: Paid / Pending / Partial (the server says Unpaid / Part paid). */
const STATUS_LABEL: Record<string, string> = { Unpaid: "Pending", "Part paid": "Partial" };
export const statusLabel = (status: string) => STATUS_LABEL[status] ?? status;
export function StatusChip({ status }: { status: string }) {
  const cls = status === "Paid" || status === "Saved" || status === "Refunded" || status === "On account" ? "good" : status === "Part paid" || status === "Part refunded" ? "warn" : status === "Cancelled" ? "muted" : "bad";
  return <span className={"chip " + cls}>{statusLabel(status)}</span>;
}

// ---------- Full-screen page (entry details): opens over everything, Back closes it ----------
export function Page({ open, title, sub, onClose, children, footer, actions }: { open: boolean; title: string; sub?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; actions?: ReactNode }) {
  useBack(open, onClose);
  if (!open) return null;
  return createPortal(
    <div className="page" role="dialog" aria-label={title}>
      <header className="bar">
        <button type="button" className="icon-btn" aria-label="Back" onClick={onClose}>
          <Icon name="back" size={24} />
        </button>
        <div className="bar-t">
          <h1>{title}</h1>
          {sub && <small>{sub}</small>}
        </div>
        {actions}
      </header>
      <div className="scroll page-body">{children}</div>
      {footer && <div className="save-bar">{footer}</div>}
    </div>,
    document.body,
  );
}

/** A titled group of rows on a page: a quiet caption, then the rows, no box around them. */
export function Section({ title, aside, children, className }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={"sec" + (className ? " " + className : "")}>
      {title != null && (
        <div className="sec-h">
          <span>{title}</span>
          {aside}
        </div>
      )}
      <div className="sec-b">{children}</div>
    </section>
  );
}

/** One label / value line in a Section. */
export const Kv = ({ k, children, strong, tone }: { k: ReactNode; children: ReactNode; strong?: boolean; tone?: "bad" | "good" }) => (
  <div className={"kv2" + (strong ? " strong" : "") + (tone ? " " + tone : "")}>
    <span>{k}</span>
    <b>{children}</b>
  </div>
);

/**
 * One entry in a list, like a chat list: a round avatar, the name and amount on the first line, the
 * number, date / time and status on the second. Everything else is on the entry's own page.
 */
export function TxRow({ name, avatar, tag, meta, amount, status, onClick, off }: { name: string; avatar: ReactNode; tag?: ReactNode; meta: ReactNode; amount: ReactNode; status?: ReactNode; onClick?: () => void; off?: boolean }) {
  const body = (
    <>
      <span className="tx-av">{avatar}</span>
      <span className="tx-m">
        <span className="tx-1">
          <span className="tx-n">
            {tag}
            {name}
          </span>
          <span className="tx-a">{amount}</span>
        </span>
        <span className="tx-2">
          <span className="tx-meta">{meta}</span>
          {status}
        </span>
      </span>
    </>
  );
  return onClick ? (
    <button type="button" className={"tx" + (off ? " off" : "")} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className={"tx" + (off ? " off" : "")}>{body}</div>
  );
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

// ---------- Lists: 10 entries a page ----------
export const PAGE_SIZE = 10;
/**
 * Pages of 10 for a list. `reset` (search text, filter) goes back to page 1 when it changes.
 * `top` goes on the list, so turning a page shows the page from its first entry.
 */
export function usePages<T>(items: T[] | null | undefined, reset: unknown = null) {
  const [page, setPage] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const all = items ?? [];
  const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  useEffect(() => setPage(0), [reset]);
  const p = Math.min(page, pages - 1);
  const go = (n: number) => {
    setPage(n);
    top.current?.scrollIntoView({ block: "start" });
  };
  return { page: p, pages, go, top, rows: all.slice(p * PAGE_SIZE, p * PAGE_SIZE + PAGE_SIZE), total: all.length };
}

/** Previous / Page x of y / Next. `more`: older entries are still on the server (Next loads them). */
export function Pager({ pg, more, loadMore, loading }: { pg: { page: number; pages: number; go: (n: number) => void; total: number }; more?: boolean; loadMore?: () => Promise<unknown>; loading?: boolean }) {
  const last = pg.page >= pg.pages - 1;
  if (pg.pages <= 1 && !more) return null;
  const next = async () => {
    if (!last) return pg.go(pg.page + 1);
    if (more && loadMore) {
      await loadMore();
      pg.go(pg.page + 1);
    }
  };
  const from = pg.page * PAGE_SIZE + 1;
  const to = Math.min(pg.total, from + PAGE_SIZE - 1);
  return (
    <nav className="pager" aria-label="Pages">
      <button type="button" className="btn ghost small" disabled={pg.page === 0} onClick={() => pg.go(pg.page - 1)} aria-label="Previous page">
        <Icon name="back" size={18} /> Prev
      </button>
      <span>
        {from}–{to} of {pg.total}
        {more ? "+" : ""}
      </span>
      <button type="button" className="btn ghost small" disabled={(last && !more) || loading} onClick={next} aria-label="Next page">
        {loading ? "Loading…" : "Next"} <Icon name="chevron" size={18} />
      </button>
    </nav>
  );
}

// ---------- Fold: a section that opens and closes (secondary details stay one tap away) ----------
const foldKey = (id: string) => "hs_fold_" + id;
function readFold(id: string, fallback: boolean) {
  try {
    const v = localStorage.getItem(foldKey(id));
    return v === null ? fallback : v === "1";
  } catch {
    return fallback;
  }
}
/**
 * A titled card whose body opens with a tap. `summary` is shown on the closed header so the key figure
 * is still visible. With `id`, the open/closed choice is remembered on this phone.
 * `plain`: a header row inside another card or form, without its own card.
 */
export function Fold({ id, title, summary, icon, tone = "", defaultOpen = false, plain = false, open: forced, children }: { id?: string; title: ReactNode; summary?: ReactNode; icon?: ReactNode; tone?: string; defaultOpen?: boolean; plain?: boolean; open?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(() => (id ? readFold(id, defaultOpen) : defaultOpen));
  // something inside needs attention (e.g. an error on a hidden field): open it
  useEffect(() => {
    if (forced) setOpen(true);
  }, [forced]);
  const toggle = () => {
    const v = !open;
    setOpen(v);
    if (id)
      try {
        localStorage.setItem(foldKey(id), v ? "1" : "0");
      } catch {
        /* private storage off: it just isn't remembered */
      }
  };
  return (
    <div className={"fold" + (plain ? " plain" : "") + (open ? " open" : "")}>
      <button type="button" className="fold-head" aria-expanded={open} onClick={toggle}>
        {icon && <span className={"fold-i " + tone}>{icon}</span>}
        <span className="fold-t">{title}</span>
        {summary != null && summary !== "" && <span className="fold-s">{summary}</span>}
        <span className="fold-c">
          <Icon name="chevron" size={16} />
        </span>
      </button>
      {open && <div className="fold-body">{children}</div>}
    </div>
  );
}
