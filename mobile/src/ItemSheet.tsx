import { useEffect, useRef, useState } from "react";
import { api, type Group, type Item } from "./api";
import { AddRow, GroupSheet, itemFromRec, nameKey, QuickAddSheet, useGroups, type QuickRec } from "./quick";
import { money, parseNum, qtyText, round2 } from "./format";
import { Empty, NumInput, Sheet, Spinner, useDebounced } from "./ui";
import { Icon } from "./icons";
import { CostMargin } from "./CostMargin";
import { costInputFrom, EMPTY_COST, type CostInput } from "./margin";

/** ci: optional Cost & Margin of a sale item (missing on drafts from older versions = Cost pending). */
export type Line = { key: string; productId: number; name: string; groupId: number; group: string; unit: string; stock: number; qty: number; rate: number; ci?: CostInput };

const cache = new Map<string, Item[]>();

/**
 * Add Item bottom sheet: group, searchable item list (searched on the server), quantity, price,
 * and the total worked out as quantity × price.
 */
export function ItemSheet({ open, mode, edit, onSave, onClose }: { open: boolean; mode: "sale" | "purchase"; groups?: Group[]; edit: Line | null; onSave: (l: Line, more: boolean) => void; onClose: () => void }) {
  const groups = useGroups();
  const [groupId, setGroupId] = useState(0);
  const [pickGroup, setPickGroup] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim(), 200);
  const [rows, setRows] = useState<Item[] | null>(null);
  const [err, setErr] = useState("");
  const [item, setItem] = useState<Item | null>(null);
  const [qty, setQty] = useState("");
  const [rate, setRate] = useState("");
  const [ci, setCi] = useState<CostInput>(EMPTY_COST);
  const seq = useRef(0);
  const rateRef = useRef<HTMLInputElement>(null);
  const [addedCount, setAddedCount] = useState(0);
  const pickedGroup = useRef(0); // the group chosen in the picker (not the one taken from an item)

  // Start fresh each time it opens (or with the line being edited)
  useEffect(() => {
    if (!open) return;
    setQ("");
    setErr("");
    setAddedCount(0);
    if (edit) {
      setItem({ id: edit.productId, name: edit.name, code: null, unit: edit.unit, groupId: edit.groupId, group: edit.group, stock: edit.stock, lastRate: edit.rate });
      setGroupId(edit.groupId);
      setQty(qtyText(edit.qty));
      setRate(String(edit.rate));
      setCi(edit.ci ?? costInputFrom(null, edit.qty));
    } else {
      setItem(null);
      setGroupId(0);
      pickedGroup.current = 0;
      setQty("");
      setRate("");
      setCi(EMPTY_COST);
    }
  }, [open, edit]);

  useEffect(() => {
    if (!open || item) return;
    const k = `${mode}|${groupId}|${dq.toLowerCase()}`;
    const hit = cache.get(k);
    setRows(hit ?? null);
    setErr("");
    const n = ++seq.current;
    api<{ items: Item[] }>(`/items?for=${mode}&q=${encodeURIComponent(dq)}${groupId ? `&groupId=${groupId}` : ""}`)
      .then((r) => {
        cache.set(k, r.items);
        if (n === seq.current) setRows(r.items);
      })
      .catch((e) => n === seq.current && !hit && setErr(e.message));
  }, [open, item, dq, groupId, mode]);

  const choose = (it: Item) => {
    setItem(it);
    setGroupId(it.groupId);
    setQty("");
    setRate(it.lastRate > 0 ? String(it.lastRate) : "");
    setCi(EMPTY_COST);
  };

  /** After "+ Add": choose the new item (or the existing one picked from "similar names"). */
  const added = async (r: QuickRec) => {
    setAdding(null);
    cache.clear();
    if (r.groupId) return choose(itemFromRec(r, mode));
    const found = await api<{ items: Item[] }>(`/items?for=${mode}&q=${encodeURIComponent(r.name)}`)
      .then((x) => x.items.find((i) => i.id === r.id))
      .catch(() => undefined);
    if (found) choose(found);
    else setQ(r.name);
  };
  const exact = !!rows?.some((it) => nameKey(it.name) === nameKey(q));
  const group = groups.find((g) => g.id === groupId);

  const nQty = parseNum(qty);
  const nRate = parseNum(rate);
  const total = Number.isFinite(nQty) && Number.isFinite(nRate) ? round2(nQty * nRate) : 0;
  const valid = !!item && nQty > 0 && Number.isFinite(nRate) && nRate >= 0;
  const short = mode === "sale" && item && nQty > 0 && nQty > item.stock;

  /** more: keep the sheet open on the item list for the next item (keeps the chosen group). */
  const save = (more = false) => {
    if (!item || !valid) return;
    onSave({ key: edit?.key ?? `${item.id}-${Date.now()}`, productId: item.id, name: item.name, groupId: item.groupId, group: item.group, unit: item.unit, stock: item.stock, qty: nQty, rate: nRate, ...(mode === "sale" ? { ci } : {}) }, more && !edit);
    if (more && !edit) {
      setAddedCount((n) => n + 1);
      setItem(null);
      setGroupId(pickedGroup.current);
      setQ("");
      setQty("");
      setRate("");
      setCi(EMPTY_COST);
    }
  };

  return (
    <>
    <Sheet
      open={open}
      title={edit ? "Edit item" : "Add item"}
      onClose={onClose}
      footer={
        item ? (
          edit ? (
            <button type="button" className="btn primary big block" disabled={!valid} onClick={() => save()}>
              Update item {valid ? "· " + money(total) : ""}
            </button>
          ) : (
            <div className="foot2">
              <button type="button" className="btn ghost big" disabled={!valid} onClick={() => save(true)}>
                <Icon name="plus" size={20} stroke={2.2} /> Add &amp; next
              </button>
              <button type="button" className="btn primary big" disabled={!valid} onClick={() => save()}>
                Add {valid ? "· " + money(total) : ""}
              </button>
            </div>
          )
        ) : addedCount > 0 ? (
          <button type="button" className="btn primary big block" onClick={onClose}>
            Done · {addedCount} item{addedCount === 1 ? "" : "s"} added
          </button>
        ) : undefined
      }
    >
      <div className="field">
        <span>Inventory group</span>
        <button type="button" className="input picker" disabled={!!item} onClick={() => setPickGroup(true)} aria-label="Inventory group">
          {group ? <b>{group.name}</b> : item ? <b>{item.group}</b> : <span className="placeholder">All groups (tap to choose)</span>}
          <span className="chev">▾</span>
        </button>
      </div>

      {!item ? (
        <>
          <label className="field">
            <span>Inventory item</span>
            <input className="input search" type="search" placeholder="Type item name or code" value={q} onChange={(e) => setQ(e.target.value)} autoFocus enterKeyHint="search" aria-label="Search item" />
          </label>
          <div className="pick-list">
            <AddRow text={q} exact={exact} what="item" onClick={() => setAdding(exact ? "" : q)} />
            {err && <div className="error-box">{err}</div>}
            {!rows && !err && <Spinner label="Searching…" />}
            {rows && rows.length === 0 && <Empty title="No item found" text={dq ? (groupId ? `Try fewer letters, choose All groups, or tap “+ Add New Item” above.` : `Try fewer letters, or tap “+ Add New Item” above.`) : "No items in this group yet."} />}
            {rows?.map((it) => (
              <button type="button" key={it.id} className="pick-row" onClick={() => choose(it)}>
                <b>{it.name}</b>
                <small>
                  {it.group} · Stock {qtyText(it.stock)} {it.unit}
                  {it.lastRate > 0 && ` · Last ${mode === "sale" ? "sold" : "bought"} ${money(it.lastRate)}`}
                </small>
              </button>
            ))}
            {rows && rows.length >= 50 && <div className="hint">Showing the first 50. Type more of the name to narrow down.</div>}
          </div>
        </>
      ) : (
        <>
          <div className="field">
            <span>Inventory item</span>
            <div className="chosen">
              <div>
                <b>{item.name}</b>
                <small>
                  {item.group} · Stock {qtyText(item.stock)} {item.unit}
                </small>
              </div>
              {!edit && (
                <button type="button" className="link" onClick={() => setItem(null)}>
                  Change
                </button>
              )}
            </div>
          </div>
          <div className="row2">
            <label className="field">
              <span>Quantity ({item.unit})</span>
              <NumInput label="Quantity" value={qty} onChange={setQty} autoFocus={!edit} onEnter={() => rateRef.current?.focus()} />
            </label>
            <label className="field">
              <span>{mode === "sale" ? "Selling price" : "Purchase price"} / {item.unit}</span>
              <NumInput label={mode === "sale" ? "Selling price" : "Purchase price"} value={rate} onChange={setRate} placeholder="0.00" inputRef={rateRef} done onEnter={() => save()} />
            </label>
          </div>
          {short && <div className="warn-box">Only {qtyText(item.stock)} {item.unit} in stock. You can still add it.</div>}
          <div className="total-box">
            <span>Total amount</span>
            <b>{money(total)}</b>
            <small>
              {Number.isFinite(nQty) && nQty > 0 ? qtyText(nQty) : 0} × {money(Number.isFinite(nRate) ? nRate : 0)}
            </small>
          </div>
          {mode === "sale" && <CostMargin sales={total} qty={Number.isFinite(nQty) && nQty > 0 ? nQty : null} unit={item.unit} value={ci} onChange={setCi} />}
        </>
      )}
    </Sheet>
    <GroupSheet
      open={pickGroup}
      value={groupId}
      allLabel="All groups"
      onClose={() => setPickGroup(false)}
      onPick={(g) => {
        setGroupId(g?.id ?? 0);
        pickedGroup.current = g?.id ?? 0;
        setPickGroup(false);
      }}
    />
    <QuickAddSheet kind="item" open={adding !== null} name={adding ?? ""} groupId={groupId || undefined} onClose={() => setAdding(null)} onDone={added} />
    </>
  );
}
