"use client";
// Searchable dropdown used on every form, with "+ Add" when the typed name isn't in the list.
// Adding opens a small popup on top of the current form (nothing on the form is reset), saves the
// record, and selects it. Records added this way are shared with every dropdown of the same kind
// on the page, so a new group also shows up in the other lines' group lists at once.
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { groupList, quickAdd } from "@/lib/quick-actions";
import type { QuickInput, QuickKind, QuickRecord } from "@/lib/quick-add";
import { btnGhost, btnPrimary, inputCls, labelCls } from "./ui";

export type { QuickKind, QuickRecord };
export type SOpt = { id: number; name: string; hint?: string; disabled?: boolean };

// ---------- who is signed in (owner-only kinds hide "+ Add" for staff) ----------
const RoleCtx = createContext<string>("STAFF");
export const RoleProvider = ({ role, children }: { role: string; children: ReactNode }) => <RoleCtx.Provider value={role}>{children}</RoleCtx.Provider>;
const OWNER_ONLY: QuickKind[] = ["narration", "ledger", "category", "account"];
export const useRole = () => useContext(RoleCtx);
export function useCanAdd(kind: QuickKind | undefined) {
  const role = useContext(RoleCtx);
  return !!kind && role !== "VIEWER" && (role === "OWNER" || !OWNER_ONLY.includes(kind));
}

// ---------- records added on this page ----------
const created: Partial<Record<QuickKind, QuickRecord[]>> = {};
const listeners = new Set<() => void>();
const NONE: QuickRecord[] = [];
export function pushCreated(kind: QuickKind, r: QuickRecord) {
  const list = created[kind] ?? [];
  created[kind] = [...list.filter((x) => x.id !== r.id), r];
  listeners.forEach((l) => l());
}
/** Read synchronously (e.g. inside a state updater right after "+ Add"). */
export const getCreated = (kind: QuickKind) => created[kind] ?? NONE;
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
export function useCreated(kind: QuickKind) {
  return useSyncExternalStore(subscribe, () => created[kind] ?? NONE, () => NONE);
}
/** The list from the server plus anything added on this page (new ones sorted in by name). */
export function useMerged<T extends { id: number }>(kind: QuickKind, list: T[], map: (r: QuickRecord) => T): T[] {
  const extra = useCreated(kind);
  return useMemo(() => {
    if (!extra.length) return list;
    const have = new Set(list.map((x) => x.id));
    const add = extra.filter((r) => !have.has(r.id)).map(map);
    return add.length ? [...list, ...add] : list;
    // map is a plain converter; recomputing on its identity would only waste work
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, extra]);
}

// ---------- matching ----------
export const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
/** Every typed word must appear somewhere in the name (or hint); names starting with the text come first. */
export function search<T extends { name: string; hint?: string }>(list: T[], q: string, limit = 50): T[] {
  const t = norm(q);
  if (!t) return list.slice(0, limit);
  const words = t.split(" ");
  const out: { x: T; s: number }[] = [];
  for (const x of list) {
    const n = norm(x.name);
    const h = x.hint ? norm(x.hint) : "";
    if (!words.every((w) => n.includes(w) || h.includes(w))) continue;
    out.push({ x, s: n.startsWith(t) ? 0 : n.split(" ").some((p) => p.startsWith(words[0])) ? 1 : 2 });
  }
  return out.sort((a, b) => a.s - b.s || a.x.name.localeCompare(b.x.name)).slice(0, limit).map((o) => o.x);
}
export const hasExact = (list: { name: string }[], q: string) => {
  const k = key(q);
  return !k || list.some((x) => key(x.name) === k);
};

// ---------- the dropdown ----------
export type AddSpec = { kind: QuickKind; defaults?: Partial<QuickInput>; onAdded?: (r: QuickRecord) => void; label?: string };

export function SearchSelect({
  options,
  value,
  onChange,
  placeholder = "Search…",
  emptyLabel,
  add,
  name,
  required,
  autoFocus,
  ariaLabel,
  className = "",
  disabled,
}: {
  options: SOpt[];
  value: number | "";
  onChange: (id: number | "") => void;
  placeholder?: string;
  /** A first choice meaning "none", e.g. "Walk-in / counter" or "All groups". */
  emptyLabel?: string;
  add?: AddSpec;
  /** Also sends the value with a normal form submit under this name. */
  name?: string;
  required?: boolean;
  autoFocus?: boolean;
  ariaLabel?: string;
  className?: string;
  disabled?: boolean;
}) {
  const canAdd = useCanAdd(add?.kind);
  const extra = useCreated(add?.kind ?? "group");
  const all = useMemo(() => {
    if (!add || !extra.length) return options;
    const have = new Set(options.map((o) => o.id));
    return [...options, ...extra.filter((r) => !have.has(r.id)).map((r) => ({ id: r.id, name: r.name }))];
  }, [options, extra, add]);
  const selected = value === "" ? undefined : all.find((o) => o.id === value);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [adding, setAdding] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();

  const matches = useMemo(() => search(all, q), [all, q]);
  // "+ Add New …" is always the first row (for users who may add): typed text that isn't in the list
  // becomes the new record's name
  const showAdd = !!add && canAdd;
  const typedNew = q.trim() !== "" && !hasExact(all, q);
  const showEmpty = emptyLabel !== undefined && q.trim() === "";
  // rows: [add?] [empty?] [matches…]
  type Row = { t: "empty" } | { t: "opt"; o: SOpt } | { t: "add" };
  const rows: Row[] = [...(showAdd ? [{ t: "add" } as Row] : []), ...(showEmpty ? [{ t: "empty" } as Row] : []), ...matches.map((o) => ({ t: "opt", o }) as Row)];
  // the keyboard starts on the first real choice, so Enter after typing still picks the best match
  const firstHi = showAdd && rows.length > 1 ? 1 : 0;
  const total = all.length;
  const addWhat = add?.label ? add.label.replace(/^./, (c) => c.toUpperCase()) : "";

  useEffect(() => {
    // keep the highlighted row in view while using the arrow keys
    listRef.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`)?.scrollIntoView({ block: "nearest" });
  }, [hi]);

  function choose(r: Row | undefined) {
    if (!r) return;
    if (r.t === "add") {
      setAdding(typedNew ? q.trim() : "");
      setOpen(false);
      return;
    }
    if (r.t === "opt" && r.o.disabled) return;
    onChange(r.t === "empty" ? "" : r.o.id);
    setQ("");
    setOpen(false);
  }

  const shown = open ? q : selected ? selected.name : "";
  return (
    <div className={`relative ${className}`}>
      {name && <input type="hidden" name={name} value={value} />}
      <input
        ref={inputRef}
        aria-label={ariaLabel}
        role="combobox"
        aria-controls={listId}
        aria-expanded={open}
        aria-autocomplete="list"
        autoComplete="off"
        disabled={disabled}
        autoFocus={autoFocus}
        value={shown}
        placeholder={selected && open ? selected.name : value === "" && emptyLabel && !open ? emptyLabel : placeholder}
        required={required && value === ""}
        onFocus={(e) => {
          setOpen(true);
          setQ("");
          setHi(showAdd ? (emptyLabel !== undefined || all.length ? 1 : 0) : 0);
          e.currentTarget.select();
        }}
        onMouseDown={(e) => document.activeElement === e.currentTarget && !open && setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setHi(showAdd && search(all, e.target.value).length ? 1 : 0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") (e.preventDefault(), setOpen(true), setHi((h) => Math.min(h + 1, rows.length - 1)));
          else if (e.key === "ArrowUp") (e.preventDefault(), setHi((h) => Math.max(h - 1, 0)));
          else if (e.key === "Enter" && open) {
            e.preventDefault();
            choose(rows[hi] ?? rows[firstHi]);
          } else if (e.key === "Escape") setOpen(false);
          else if (e.key === "Tab" && open && q.trim() && matches.length === 1) choose({ t: "opt", o: matches[0] });
        }}
        className={`${inputCls} pr-8 ${selected ? "font-medium" : ""} ${value === "" && !open ? "placeholder:text-mute" : ""}`}
      />
      <span aria-hidden className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-mute">▾</span>
      {open && (
        <ul ref={listRef} id={listId} role="listbox" className="absolute z-30 mt-1 max-h-72 w-full min-w-56 overflow-auto rounded-xl border border-line bg-white p-1 shadow-[0_8px_24px_rgba(16,24,40,.12)]">
          {rows.filter((r) => r.t !== "add").length === 0 && <li className="px-3 py-2 text-sm text-mute">{q.trim() ? "Nothing found." : "The list is empty."}</li>}
          {rows.map((r, i) => (
            <li
              key={r.t === "opt" ? r.o.id : r.t}
              data-i={i}
              role="option"
              aria-selected={r.t === "opt" ? r.o.id === value : r.t === "empty" ? value === "" : false}
              onMouseDown={(e) => (e.preventDefault(), choose(r))}
              onMouseEnter={() => setHi(i)}
              className={`flex min-h-10 cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm ${i === hi ? "bg-tint" : ""} ${r.t === "opt" && r.o.disabled ? "cursor-not-allowed opacity-50" : ""} ${r.t === "add" ? "mb-1 border-b border-line font-semibold text-navy" : ""}`}
            >
              {r.t === "empty" && <span className="text-mute">{emptyLabel}</span>}
              {r.t === "opt" && (
                <>
                  <span className={r.o.id === value ? "font-semibold" : ""}>{r.o.name}</span>
                  {r.o.hint && <span className="shrink-0 text-xs text-mute">{r.o.hint}</span>}
                </>
              )}
              {r.t === "add" && (
                <span className="flex min-w-0 items-center gap-1.5">
                  <span aria-hidden className="text-base leading-none">+</span>
                  <span className="truncate">Add New {addWhat}{typedNew ? <>: &ldquo;{q.trim()}&rdquo;</> : null}</span>
                </span>
              )}
            </li>
          ))}
          {!q && total > matches.length && <li className="px-3 py-1.5 text-xs text-mute">Type to search all {total}…</li>}
        </ul>
      )}
      {adding !== null && add && (
        <QuickAddDialog
          kind={add.kind}
          name={adding}
          defaults={add.defaults}
          onClose={() => {
            setAdding(null);
            inputRef.current?.focus();
          }}
          onDone={(r, isNew) => {
            if (isNew) pushCreated(add.kind, r);
            onChange(r.id);
            add.onAdded?.(r);
            setAdding(null);
            setQ("");
          }}
        />
      )}
    </div>
  );
}

/** For plain forms (filters, settings): keeps its own value and sends it under `name`. */
export function SearchSelectField({ defaultValue, onChange, ...rest }: Omit<Parameters<typeof SearchSelect>[0], "value" | "onChange"> & { name: string; defaultValue?: number | null; onChange?: (id: number | "") => void }) {
  const [v, setV] = useState<number | "">(defaultValue ?? "");
  return (
    <SearchSelect
      {...rest}
      value={v}
      onChange={(x) => {
        setV(x);
        onChange?.(x);
      }}
    />
  );
}

// ---------- the "+ Add" popup ----------
const TITLES: Record<QuickKind, string> = {
  item: "New inventory item",
  group: "New inventory group",
  customer: "New party",
  supplier: "New party",
  narration: "New narration",
  ledger: "New sales ledger",
  category: "New expense category",
  account: "New cash / bank account",
};
const dialogStack: symbol[] = [];
const UNITS = ["pcs", "kg", "g", "ltr", "ml", "bag", "box", "pkt", "mtr", "ft", "dozen", "set", "pair", "roll", "bottle", "ton", "quintal"];

export function QuickAddDialog({
  kind,
  name: initialName,
  defaults,
  onClose,
  onDone,
}: {
  kind: QuickKind;
  name: string;
  defaults?: Partial<QuickInput>;
  onClose: () => void;
  /** isNew is false when an existing record was picked instead. */
  onDone: (r: QuickRecord, isNew: boolean) => void;
}) {
  const [f, setF] = useState<Record<string, string>>(() => ({
    name: initialName,
    unit: (defaults?.unit as string) ?? "pcs",
    purchasePrice: "",
    salePrice: "",
    phone: "",
    openingBalance: "",
    openingSide: kind === "supplier" ? "WE_OWE" : "THEY_OWE",
    accountType: "BANK",
  }));
  const [groupId, setGroupId] = useState<number | "">((defaults?.groupId as number | undefined) ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [similar, setSimilar] = useState<{ id: number; name: string; note?: string }[] | null>(null);
  const groupsFromPage = useContext(GroupsCtx);
  const [loaded, setLoaded] = useState<SOpt[]>([]);
  const groupOpts = useMerged("group", groupsFromPage.length ? groupsFromPage : loaded, (r) => ({ id: r.id, name: r.name }));
  const set = (k: string, v: string) => (setF((x) => ({ ...x, [k]: v })), setError(""), setSimilar(null));

  // Escape closes only the top popup (the group popup can open over the item popup)
  const [me] = useState(() => Symbol());
  useEffect(() => {
    dialogStack.push(me);
    return () => void dialogStack.splice(dialogStack.indexOf(me), 1);
  }, [me]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && dialogStack[dialogStack.length - 1] === me && !busy && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [busy, onClose, me]);
  // the item popup needs the group list; load it when the form didn't provide one
  useEffect(() => {
    if (kind !== "item" || groupsFromPage.length) return;
    let live = true;
    groupList().then((g) => live && setLoaded(g)).catch(() => {});
    return () => {
      live = false;
    };
  }, [kind, groupsFromPage.length]);

  async function save(force = false) {
    const nm = f.name.trim();
    if (!nm) return setError("Type the name.");
    if (kind === "item" && groupId === "") return setError("Choose the item's group. Every item needs a group.");
    const num = (v: string) => (v.trim() === "" ? null : Number(v.replace(/,/g, "")));
    for (const k of ["purchasePrice", "salePrice", "openingBalance"]) {
      const v = num(f[k]);
      if (v !== null && (!isFinite(v) || v < 0)) return setError("Enter amounts as numbers, like 120 or 99.50.");
    }
    if (kind === "customer" || kind === "supplier") {
      if (f.phone.trim() && !/^[0-9+\-\s()]{5,20}$/.test(f.phone.trim())) return setError("Enter a valid mobile number (digits only).");
    }
    setBusy(true);
    setError("");
    try {
      const input: QuickInput = {
        ...defaults,
        kind,
        name: nm,
        force,
        ...(kind === "item" ? { groupId: groupId === "" ? null : groupId, unit: f.unit.trim() || "pcs", purchasePrice: num(f.purchasePrice), salePrice: num(f.salePrice) } : {}),
        ...(kind === "customer" || kind === "supplier" ? { phone: f.phone.trim() || null, openingBalance: num(f.openingBalance), openingSide: f.openingSide as "THEY_OWE" | "WE_OWE" } : {}),
        ...(kind === "account" ? { accountType: f.accountType as "CASH" | "BANK" | "UPI" } : {}),
      };
      const r = await quickAdd(input);
      if (r.ok) {
        if (r.existed) {
          setNote(r.existed);
          setTimeout(() => onDone(r.record, true), 900);
        } else onDone(r.record, true);
      } else if ("similar" in r) setSimilar(r.similar);
      else setError(r.error);
    } catch {
      setError("Could not save. Check your internet and try again.");
    } finally {
      setBusy(false);
    }
  }

  const enter = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.defaultPrevented && !(e.target instanceof HTMLTextAreaElement)) {
      e.preventDefault();
      e.stopPropagation();
      if (!busy) save();
    }
  };
  const party = kind === "customer" || kind === "supplier";
  const nameLabel = kind === "item" ? "Item name" : kind === "narration" ? "Narration" : kind === "customer" || kind === "supplier" ? "Party name" : "Name";

  if (typeof document === "undefined") return null;
  return createPortal(
    <div data-qa-open className="hs-fade fixed inset-0 z-50 flex items-end justify-center bg-black/35 sm:items-center" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={TITLES[kind]} className="hs-sheet max-h-[92vh] w-full max-w-md overflow-auto rounded-t-2xl bg-white p-5 sm:rounded-2xl" onKeyDown={enter}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-bold">{TITLES[kind]}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="h-9 w-9 rounded-full text-mute hover:bg-tint">
            ✕
          </button>
        </div>
        <div className="space-y-3">
          <label className="block">
            <span className={labelCls}>{nameLabel} *</span>
            <input value={f.name} onChange={(e) => set("name", e.target.value)} className={inputCls} autoFocus maxLength={kind === "narration" ? 200 : 120} />
          </label>
          {kind === "item" && (
            <>
              <div className="block">
                <span className={labelCls}>Inventory group *</span>
                <SearchSelect options={groupOpts} value={groupId} onChange={(g) => (setGroupId(g), setError(""))} placeholder="Search group…" add={{ kind: "group", label: "group" }} ariaLabel="Inventory group" />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <label className="block">
                  <span className={labelCls}>Unit</span>
                  <input list="qa-units" value={f.unit} onChange={(e) => set("unit", e.target.value)} className={inputCls} maxLength={10} />
                  <datalist id="qa-units">{UNITS.map((u) => <option key={u} value={u} />)}</datalist>
                </label>
                <label className="block">
                  <span className={labelCls}>Purchase ₹</span>
                  <input inputMode="decimal" value={f.purchasePrice} onChange={(e) => set("purchasePrice", e.target.value)} placeholder="If known" className={`${inputCls} text-right`} />
                </label>
                <label className="block">
                  <span className={labelCls}>Selling ₹</span>
                  <input inputMode="decimal" value={f.salePrice} onChange={(e) => set("salePrice", e.target.value)} placeholder="Optional" className={`${inputCls} text-right`} />
                </label>
              </div>
            </>
          )}
          {party && (
            <>
              <label className="block">
                <span className={labelCls}>Mobile number</span>
                <input inputMode="tel" value={f.phone} onChange={(e) => set("phone", e.target.value)} placeholder="If available" className={inputCls} maxLength={20} />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className={labelCls}>Opening balance ₹</span>
                  <input inputMode="decimal" value={f.openingBalance} onChange={(e) => set("openingBalance", e.target.value)} placeholder="0" className={`${inputCls} text-right`} />
                </label>
                <label className="block">
                  <span className={labelCls}>Balance is</span>
                  <select value={f.openingSide} onChange={(e) => set("openingSide", e.target.value)} className={inputCls}>
                    <option value="THEY_OWE">Receivable (they owe us)</option>
                    <option value="WE_OWE">Payable (we owe them)</option>
                  </select>
                </label>
              </div>
            </>
          )}
          {kind === "account" && (
            <label className="block">
              <span className={labelCls}>Type</span>
              <select value={f.accountType} onChange={(e) => set("accountType", e.target.value)} className={inputCls}>
                <option value="CASH">Cash</option>
                <option value="BANK">Bank</option>
                <option value="UPI">UPI</option>
              </select>
            </label>
          )}
          {similar && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
              <div className="mb-2 font-semibold">Similar names already exist. Is it one of these?</div>
              <div className="flex flex-wrap gap-1.5">
                {similar.map((s) => (
                  <button key={s.id} type="button" onClick={() => onDone({ id: s.id, name: s.name }, false)} className="rounded-full border border-line bg-white px-2.5 py-1 font-medium hover:bg-tint">
                    Use {s.name}
                    {s.note && <span className="font-normal text-mute"> ({s.note})</span>}
                  </button>
                ))}
              </div>
              <button type="button" disabled={busy} onClick={() => save(true)} className="mt-2 text-[13px] font-semibold text-navy underline">
                No, save &ldquo;{f.name.trim()}&rdquo; as new
              </button>
            </div>
          )}
          {error && <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-danger">{error}</div>}
          {note && <div role="status" className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-good">{note}</div>}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" className={btnGhost} onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="button" className={btnPrimary} onClick={() => save()} disabled={busy || !!note}>
              {busy ? "Saving…" : "Save and select"}
            </button>
          </div>
          <p className="text-xs text-mute">The rest of your entry stays as it is.</p>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Groups for the item popup's group list; forms that have the group list wrap themselves in this. */
const GroupsCtx = createContext<SOpt[]>([]);
export const GroupsProvider = ({ groups, children }: { groups: SOpt[]; children: ReactNode }) => <GroupsCtx.Provider value={groups}>{children}</GroupsCtx.Provider>;
