import { useEffect, useRef, useState } from "react";
import { api, type Group, type Item } from "./api";
import { money, parseNum, qtyText, round2 } from "./format";
import { Empty, NumInput, Sheet, Spinner, useDebounced } from "./ui";

export type Line = { key: string; productId: number; name: string; groupId: number; group: string; unit: string; stock: number; qty: number; rate: number };

const cache = new Map<string, Item[]>();

/**
 * Add Item bottom sheet: group, searchable item list (searched on the server), quantity, price,
 * and the total worked out as quantity × price.
 */
export function ItemSheet({ open, mode, groups, edit, onSave, onClose }: { open: boolean; mode: "sale" | "purchase"; groups: Group[]; edit: Line | null; onSave: (l: Line) => void; onClose: () => void }) {
  const [groupId, setGroupId] = useState(0);
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim(), 200);
  const [rows, setRows] = useState<Item[] | null>(null);
  const [err, setErr] = useState("");
  const [item, setItem] = useState<Item | null>(null);
  const [qty, setQty] = useState("");
  const [rate, setRate] = useState("");
  const seq = useRef(0);

  // Start fresh each time it opens (or with the line being edited)
  useEffect(() => {
    if (!open) return;
    setQ("");
    setErr("");
    if (edit) {
      setItem({ id: edit.productId, name: edit.name, code: null, unit: edit.unit, groupId: edit.groupId, group: edit.group, stock: edit.stock, lastRate: edit.rate });
      setGroupId(edit.groupId);
      setQty(qtyText(edit.qty));
      setRate(String(edit.rate));
    } else {
      setItem(null);
      setGroupId(0);
      setQty("");
      setRate("");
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
  };

  const nQty = parseNum(qty);
  const nRate = parseNum(rate);
  const total = Number.isFinite(nQty) && Number.isFinite(nRate) ? round2(nQty * nRate) : 0;
  const valid = !!item && nQty > 0 && Number.isFinite(nRate) && nRate >= 0;
  const short = mode === "sale" && item && nQty > 0 && nQty > item.stock;

  const save = () => {
    if (!item || !valid) return;
    onSave({ key: edit?.key ?? `${item.id}-${Date.now()}`, productId: item.id, name: item.name, groupId: item.groupId, group: item.group, unit: item.unit, stock: item.stock, qty: nQty, rate: nRate });
  };

  return (
    <Sheet
      open={open}
      title={edit ? "Edit item" : "Add item"}
      onClose={onClose}
      footer={
        item ? (
          <button type="button" className="btn primary big block" disabled={!valid} onClick={save}>
            {edit ? "Update item" : "Add item"} {valid ? "· " + money(total) : ""}
          </button>
        ) : undefined
      }
    >
      <label className="field">
        <span>Inventory group</span>
        <select className="input" value={groupId} disabled={!!item} onChange={(e) => setGroupId(Number(e.target.value))} aria-label="Inventory group">
          <option value={0}>All groups</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      </label>

      {!item ? (
        <>
          <label className="field">
            <span>Inventory item</span>
            <input className="input search" type="search" placeholder="Type item name or code" value={q} onChange={(e) => setQ(e.target.value)} autoFocus enterKeyHint="search" aria-label="Search item" />
          </label>
          <div className="pick-list">
            {err && <div className="error-box">{err}</div>}
            {!rows && !err && <Spinner label="Searching…" />}
            {rows && rows.length === 0 && <Empty title="No item found" text={dq ? (groupId ? "Try fewer letters, or choose All groups." : "Try fewer letters.") : "No items in this group."} />}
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
              <NumInput label="Quantity" value={qty} onChange={setQty} autoFocus={!edit} />
            </label>
            <label className="field">
              <span>{mode === "sale" ? "Selling price" : "Purchase price"} / {item.unit}</span>
              <NumInput label={mode === "sale" ? "Selling price" : "Purchase price"} value={rate} onChange={setRate} placeholder="0.00" />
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
        </>
      )}
    </Sheet>
  );
}
