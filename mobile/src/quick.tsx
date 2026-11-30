// "+ Add" from the app's pickers: a small sheet that adds a new item, group or party
// on the server, then hands it back so the picker selects it. The invoice underneath is untouched.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { api, type Group, type Item, type Party } from "./api";
import { cleanNum, parseNum } from "./format";
import { NumInput, Sheet, useUi } from "./ui";

export type QuickRec = Rec;
export type QuickKind = "item" | "group" | "customer" | "supplier";
type Rec = { id: number; name: string; code?: string | null; unit?: string; groupId?: number | null; group?: string | null; purchasePrice?: number | null; salePrice?: number | null; phone?: string | null; balance?: number };
type Result = { ok: true; record: Rec; existed?: string } | { ok: false; similar: Similar[] } | { ok: false; error: string };
type Similar = { id: number; name: string; note?: string };

// ---------- groups: from login, plus any added in the app ----------
let groupList: Group[] = [];
const listeners = new Set<() => void>();
export function setGroups(g: Group[]) {
  groupList = [...g].sort((a, b) => a.name.localeCompare(b.name));
  listeners.forEach((l) => l());
}
const addGroup = (g: Group) => !groupList.some((x) => x.id === g.id) && setGroups([...groupList, g]);
export const useGroups = () => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => groupList);

/** Same name ignoring case, spaces and punctuation. */
export const nameKey = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
/** Every typed word appears in the name; names starting with the text first. */
export function matchList<T extends { name: string }>(list: T[], q: string) {
  const t = q.toLowerCase().replace(/\s+/g, " ").trim();
  if (!t) return list;
  const words = t.split(" ");
  return list
    .filter((x) => words.every((w) => x.name.toLowerCase().includes(w)))
    .sort((a, b) => Number(!a.name.toLowerCase().startsWith(t)) - Number(!b.name.toLowerCase().startsWith(t)) || a.name.localeCompare(b.name));
}

/** The "+ Add New …" row, always first in a search list. Typed text that isn't in the list becomes the new name. */
export function AddRow({ text, what, onClick, exact = false }: { text: string; what: string; onClick: () => void; exact?: boolean }) {
  const typed = !exact && text.trim() ? text.trim() : "";
  const What = what.replace(/^./, (c) => c.toUpperCase());
  return (
    <button type="button" className="pick-row add-row" onClick={onClick}>
      <b>+ Add New {What}</b>
      <small>{typed ? `Name: “${typed}”. The rest of your entry stays as it is.` : `Create a new ${what} without leaving this entry`}</small>
    </button>
  );
}

const TITLE: Record<QuickKind, string> = { item: "New item", group: "New group", customer: "New party", supplier: "New party" };
const UNITS = ["pcs", "kg", "bag", "box", "pkt", "dozen", "ltr", "mtr", "set"];

/**
 * The add sheet. onDone gets the saved record (or the existing one when that name was already there,
 * or one of the similar names the user tapped instead).
 */
export function QuickAddSheet({ kind, open, name, groupId: startGroup, onClose, onDone }: { kind: QuickKind; open: boolean; name: string; groupId?: number; onClose: () => void; onDone: (r: Rec) => void }) {
  const ui = useUi();
  const groups = useGroups();
  const [f, setF] = useState({ name: "", unit: "pcs", purchase: "", sale: "", phone: "", opening: "", side: "" });
  const [groupId, setGroupId] = useState(0);
  const [pickGroup, setPickGroup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [similar, setSimilar] = useState<Similar[] | null>(null);

  useEffect(() => {
    if (!open) return;
    setF({ name: name.trim(), unit: "pcs", purchase: "", sale: "", phone: "", opening: "", side: kind === "supplier" ? "WE_OWE" : "THEY_OWE" });
    setGroupId(startGroup ?? 0);
    setError("");
    setSimilar(null);
  }, [open, name, startGroup, kind]);

  const set = (k: keyof typeof f, v: string) => {
    setF((x) => ({ ...x, [k]: v }));
    setError("");
    setSimilar(null);
  };
  const party = kind === "customer" || kind === "supplier";
  const group = groups.find((g) => g.id === groupId);

  const save = async (force = false) => {
    if (busy) return;
    const nm = f.name.replace(/\s+/g, " ").trim();
    if (!nm) return setError("Type the name.");
    if (kind === "item" && !groupId) return setError("Choose the item's group. Every item needs a group.");
    if (party && f.phone.trim() && !/^[0-9+\-\s()]{5,20}$/.test(f.phone.trim())) return setError("Enter a valid mobile number (digits only).");
    const num = (v: string) => (v.trim() === "" ? null : parseNum(v));
    setBusy(true);
    setError("");
    try {
      const r = await api<Result>("/quick-add", {
        method: "POST",
        body: {
          kind,
          name: nm,
          force,
          ...(kind === "item" ? { groupId, unit: f.unit.trim() || "pcs", purchasePrice: num(f.purchase), salePrice: num(f.sale) } : {}),
          ...(party ? { phone: f.phone.trim() || null, openingBalance: num(f.opening), openingSide: f.side } : {}),
        },
      });
      if (r.ok) {
        if (kind === "group") addGroup({ id: r.record.id, name: r.record.name });
        ui.toast(r.existed ?? `“${r.record.name}” added`);
        onDone(r.record);
      } else if ("similar" in r) setSimilar(r.similar);
      else setError(r.error);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Sheet
        open={open}
        title={TITLE[kind]}
        onClose={onClose}
        footer={
          <button type="button" className="btn primary big block" disabled={busy} onClick={() => save()}>
            {busy ? "Saving…" : "Save and select"}
          </button>
        }
      >
        <label className="field">
          <span>{kind === "item" ? "Item name" : kind === "group" ? "Group name" : "Party name"} *</span>
          <input className="input" value={f.name} maxLength={120} autoFocus onChange={(e) => set("name", e.target.value)} enterKeyHint="done" />
        </label>
        {kind === "item" && (
          <>
            <div className="field">
              <span>Inventory group *</span>
              <button type="button" className="input picker" aria-label="Inventory group" onClick={() => setPickGroup(true)}>
                {group ? <b>{group.name}</b> : <span className="placeholder">Choose group (tap)</span>}
                <span className="chev">▾</span>
              </button>
            </div>
            <label className="field">
              <span>Unit</span>
              <input className="input" value={f.unit} maxLength={10} onChange={(e) => set("unit", e.target.value)} />
            </label>
            <div className="unit-chips">
              {UNITS.map((u) => (
                <button type="button" key={u} className={"chip-btn" + (f.unit === u ? " on" : "")} onClick={() => set("unit", u)}>
                  {u}
                </button>
              ))}
            </div>
            <div className="row2">
              <label className="field">
                <span>Purchase price</span>
                <NumInput label="Purchase price" value={f.purchase} onChange={(v) => set("purchase", v)} placeholder="If known" />
              </label>
              <label className="field">
                <span>Selling price</span>
                <NumInput label="Selling price" value={f.sale} onChange={(v) => set("sale", v)} placeholder="Optional" />
              </label>
            </div>
          </>
        )}
        {party && (
          <>
            <label className="field">
              <span>Mobile number</span>
              <input className="input" type="tel" inputMode="tel" placeholder="If available" maxLength={20} value={f.phone} onChange={(e) => set("phone", e.target.value.replace(/[^\d+\-\s]/g, ""))} />
            </label>
            <label className="field">
              <span>Opening balance</span>
              <NumInput label="Opening balance" value={f.opening} onChange={(v) => set("opening", cleanNum(v))} placeholder="0" />
            </label>
            {parseNum(f.opening) > 0 && (
              <div className="seg" role="tablist">
                {(["THEY_OWE", "WE_OWE"] as const).map((s) => (
                  <button type="button" key={s} className={f.side === s ? "on" : ""} onClick={() => set("side", s)}>
                    {s === "THEY_OWE" ? "Receivable (they owe us)" : "Payable (we owe them)"}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        {similar && (
          <div className="warn-box">
            Similar names already exist. Is it one of these?
            <div className="pick-list similar">
              {similar.map((s) => (
                <button type="button" key={s.id} className="pick-row" onClick={() => onDone({ id: s.id, name: s.name })}>
                  <b>Use {s.name}</b>
                  {s.note && <small>{s.note}</small>}
                </button>
              ))}
            </div>
            <button type="button" className="link" disabled={busy} onClick={() => save(true)}>
              No, save “{f.name.trim()}” as new
            </button>
          </div>
        )}
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
        <div className="hint">Your invoice stays as it is.</div>
      </Sheet>
      {kind === "item" && (
        <GroupSheet
          open={pickGroup}
          value={groupId}
          onClose={() => setPickGroup(false)}
          onPick={(g) => {
            setGroupId(g?.id ?? 0);
            setError("");
            setPickGroup(false);
          }}
        />
      )}
    </>
  );
}

/** Searchable group list with "+ Add". allLabel adds an "All groups" choice at the top. */
export function GroupSheet({ open, value, onClose, onPick, allLabel }: { open: boolean; value: number; onClose: () => void; onPick: (g: Group | null) => void; allLabel?: string }) {
  const groups = useGroups();
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  useEffect(() => {
    if (open) setQ("");
  }, [open]);
  const rows = useMemo(() => matchList(groups, q), [groups, q]);
  const exact = groups.some((g) => nameKey(g.name) === nameKey(q));
  return (
    <>
      <Sheet open={open} title="Choose group" onClose={onClose}>
        <input className="input search" type="search" placeholder="Search group" value={q} onChange={(e) => setQ(e.target.value)} autoFocus enterKeyHint="search" aria-label="Search group" />
        <div className="pick-list">
          <AddRow text={q} exact={exact} what="group" onClick={() => setAdding(exact ? "" : q)} />
          {allLabel && !q.trim() && (
            <button type="button" className={"pick-row" + (!value ? " sel" : "")} onClick={() => onPick(null)}>
              <b>{allLabel}</b>
            </button>
          )}
          {rows.map((g) => (
            <button type="button" key={g.id} className={"pick-row" + (g.id === value ? " sel" : "")} onClick={() => onPick(g)}>
              <b>{g.name}</b>
            </button>
          ))}
          {rows.length === 0 && q.trim() && <div className="hint">No group called “{q.trim()}”.</div>}
        </div>
      </Sheet>
      <QuickAddSheet
        kind="group"
        open={adding !== null}
        name={adding ?? ""}
        onClose={() => setAdding(null)}
        onDone={(r) => {
          setAdding(null);
          onPick({ id: r.id, name: r.name });
        }}
      />
    </>
  );
}

/** A record from the add sheet in the shape the item list uses. */
export const itemFromRec = (r: Rec, mode: "sale" | "purchase"): Item => ({
  id: r.id,
  name: r.name,
  code: r.code ?? null,
  unit: r.unit ?? "pcs",
  groupId: r.groupId ?? 0,
  group: r.group ?? "",
  stock: 0,
  lastRate: (mode === "sale" ? r.salePrice : r.purchasePrice) ?? 0,
});
export const partyFromRec = (r: Rec): Party => ({ id: r.id, name: r.name, phone: r.phone ?? null, town: null, balance: r.balance ?? 0 });
