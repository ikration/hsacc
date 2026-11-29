"use client";
import { useActionState, useMemo, useState } from "react";
import { saveValueSale } from "@/lib/actions";
import { FormMessage, Submit, useKeepForm } from "./forms";
import { Field, inputCls, btnGhost } from "./ui";
import { GroupsProvider, SearchSelect, useCreated, useMerged, type QuickRecord } from "./search-select";
import { useGroups } from "./product-picker";

type Opt = { id: number; name: string };
type Acc = { id: number; name: string; type: string };
export type ItemOpt = { name: string; unit: string; groupId: number | null; rate: number | null };
export type NarrationOpt = { id: number; text: string; channel: string | null; groupId: number | null };
type Basis = "margin" | "cost" | "pct";
type Line = { key: number; groupId: number | ""; item: string; qty: string; unit: string; rate: string; narration: string; save: boolean; sales: string; m: string };

const n = (s: string) => (s.trim() === "" || isNaN(Number(s)) ? 0 : Number(s));
const r2 = (x: number) => Math.round(x * 100) / 100;
const fmt = (x: number) => x.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export type ValueSaleInitial = {
  id?: number;
  channel: "RETAIL" | "WHOLESALE";
  date: string;
  partyId: number | null;
  note: string;
  lines: { groupId: number; item: string; qty: string; unit: string; rate: string; narration: string; sales: string; cost: string }[];
  payments: { accountId: number; amount: string }[];
  credit: string;
};

export function ValueSaleForm({ groups: groupsIn, items, narrations: narrIn, customers, accounts, initial }: { groups: Opt[]; items: ItemOpt[]; narrations: NarrationOpt[]; customers: Opt[]; accounts: Acc[]; initial: ValueSaleInitial }) {
  const [state, action, busy] = useActionState(saveValueSale, undefined);
  const groups = useGroups(groupsIn);
  const narrations = useMerged("narration", narrIn, (r) => ({ id: r.id, text: r.name, channel: r.channel ?? null, groupId: r.groupId ?? null }));
  const newItems = useCreated("item");
  const onSubmit = useKeepForm(action);
  const [clientKey] = useState(() => crypto.randomUUID());
  const ch = initial.channel;
  const wholesale = ch === "WHOLESALE";
  const [date, setDate] = useState(initial.date);
  const [partyId, setPartyId] = useState<number | "">(initial.partyId ?? "");
  const [note, setNote] = useState(initial.note);
  const [saveNote, setSaveNote] = useState(false);
  const [basis, setBasis] = useState<Basis>("margin");
  const blank = (key: number): Line => ({ key, groupId: "", item: "", qty: "", unit: "", rate: "", narration: "", save: false, sales: "", m: "" });
  const [lines, setLines] = useState<Line[]>(() =>
    initial.lines.length
      ? initial.lines.map((l, i) => ({ key: i, groupId: l.groupId, item: l.item, qty: l.qty, unit: l.unit, rate: l.rate, narration: l.narration, save: false, sales: l.sales, m: String(r2(n(l.sales) - n(l.cost))) }))
      : [blank(0)],
  );
  const [pay, setPay] = useState<Record<number, string>>(() => Object.fromEntries(initial.payments.map((p) => [p.accountId, p.amount])));
  const [credit, setCredit] = useState(initial.credit);

  const myNarr = useMemo(() => narrations.filter((x) => !x.channel || x.channel === ch), [narrations, ch]);
  /** Total of a line: quantity × price when both are typed, otherwise the total typed. */
  const totalOf = (l: Line) => (l.qty.trim() && l.rate.trim() ? r2(n(l.qty) * n(l.rate)) : n(l.sales));
  const costOf = (l: Line) => {
    const s = totalOf(l);
    if (l.m.trim() === "") return null;
    return r2(basis === "margin" ? s - n(l.m) : basis === "cost" ? n(l.m) : s * (1 - n(l.m) / 100));
  };
  const set = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const setGroup = (l: Line, g: number | "") => set(l.key, { groupId: g });
  const setItem = (l: Line, name: string, rec?: QuickRecord) => {
    const it = rec ? { unit: rec.unit ?? "", rate: rec.salePrice ?? null, groupId: rec.groupId ?? null } : items.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
    const patch: Partial<Line> = { item: name };
    if (it) {
      if (!l.unit) patch.unit = it.unit;
      if (!l.rate && it.rate) patch.rate = String(it.rate);
      if (l.groupId === "" && it.groupId) patch.groupId = it.groupId;
    }
    set(l.key, patch);
  };
  // Item list: names from stock and earlier sales use negative ids (their place in the list);
  // items added with "+ Add" on this page keep their real (positive) id.
  const itemValue = (l: Line): number | "" => {
    const t = l.item.trim().toLowerCase();
    if (!t) return "";
    const i = items.findIndex((x) => x.name.toLowerCase() === t);
    if (i >= 0) return -(i + 1);
    return newItems.find((x) => x.name.toLowerCase() === t)?.id ?? "";
  };
  const itemOpts = (l: Line) => {
    const out: { id: number; name: string; hint?: string }[] = [];
    items.forEach((x, i) => (l.groupId === "" || x.groupId === l.groupId) && out.push({ id: -(i + 1), name: x.name, hint: x.unit || undefined }));
    // an item typed on an older entry that's no longer in the list still shows
    if (l.item.trim() && itemValue(l) === "") out.unshift({ id: -1e9, name: l.item.trim() });
    return out;
  };
  const pickItem = (l: Line, id: number | "") => {
    if (id === "") return set(l.key, { item: "" });
    if (id === -1e9) return;
    if (id < 0) return setItem(l, items[-id - 1].name);
    const r = newItems.find((x) => x.id === id);
    if (r) setItem(l, r.name, r);
  };
  const addNarration = (text: string) => setNote((v) => (v.trim() ? `${v.trim()}, ${text}` : text));

  const changeBasis = (b: Basis) => {
    // keep the same cost when switching how it's typed
    setLines((ls) =>
      ls.map((l) => {
        const c = costOf(l);
        if (c === null) return l;
        const s = totalOf(l);
        return { ...l, m: String(b === "margin" ? r2(s - c) : b === "cost" ? c : s ? r2(((s - c) / s) * 100) : 0) };
      }),
    );
    setBasis(b);
  };

  const used = lines.filter((l) => l.groupId !== "" || totalOf(l) || l.narration.trim() || l.item.trim() || l.m.trim());
  const total = r2(used.reduce((a, l) => a + totalOf(l), 0));
  const cost = r2(used.reduce((a, l) => a + (costOf(l) ?? 0), 0));
  const profit = r2(total - cost);
  const paid = r2(accounts.reduce((a, x) => a + n(pay[x.id] ?? ""), 0));
  const diff = r2(total - paid - n(credit));
  const known = new Set(myNarr.map((x) => x.text.toLowerCase()));
  const fillRest = (target: number | "credit") => {
    if (diff === 0) return;
    if (target === "credit") setCredit(String(r2(n(credit) + diff)));
    else setPay((p) => ({ ...p, [target]: String(r2(n(p[target] ?? "") + diff)) }));
  };

  const payload = JSON.stringify({
    id: initial.id,
    clientKey: initial.id ? undefined : clientKey,
    channel: ch,
    date,
    partyId: partyId === "" ? null : partyId,
    note,
    saveNarration: saveNote,
    lines: used.map((l) => ({ groupId: l.groupId, item: l.item.trim(), qty: l.qty.trim(), unit: l.unit.trim(), rate: l.qty.trim() ? l.rate.trim() : "", narration: l.narration.trim(), sales: String(totalOf(l)), cost: String(costOf(l) ?? totalOf(l)) })),
    payments: Object.entries(pay).filter(([, v]) => n(v) > 0).map(([accountId, amount]) => ({ accountId: Number(accountId), amount })),
    credit: credit || "0",
  });
  const mLabel = basis === "margin" ? "Margin ₹" : basis === "cost" ? "Cost ₹" : "Margin %";
  const cashAcc = accounts.find((a) => a.type === "CASH");

  return (
    <GroupsProvider groups={groups}>
    <form onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="data" value={payload} />
      <FormMessage state={state} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Date">
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} required />
        </Field>
        <Field label={wholesale ? "Customer (required)" : "Customer (only if some is on credit)"} className="sm:col-span-2">
          <SearchSelect
            options={customers}
            value={partyId}
            onChange={setPartyId}
            emptyLabel={wholesale ? undefined : "Walk-in / counter"}
            placeholder={wholesale ? "Search customer…" : "Walk-in / counter (type to search)"}
            required={wholesale}
            autoFocus={wholesale}
            ariaLabel="Customer"
            add={{ kind: "customer", label: "customer" }}
          />
        </Field>
      </div>

      <div className="rounded-xl border border-line bg-white p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold">{wholesale ? "Goods sold" : "Sales by group"}</div>
          <div className="flex items-center gap-1 text-[13px]">
            <span className="text-mute">I&apos;ll type:</span>
            {(["margin", "cost", "pct"] as Basis[]).map((b) => (
              <button key={b} type="button" onClick={() => changeBasis(b)} className={`rounded-full border px-2.5 py-1 font-semibold ${basis === b ? "border-navy bg-navy text-white" : "border-line bg-white"}`}>
                {b === "margin" ? "Margin ₹" : b === "cost" ? "Cost ₹" : "Margin %"}
              </button>
            ))}
          </div>
        </div>
        <div className="space-y-2">
          {lines.map((l, i) => {
            const c = costOf(l);
            const t = totalOf(l);
            const p = c === null ? null : r2(t - c);
            const auto = !!(l.qty.trim() && l.rate.trim());
            return (
              <div key={l.key} className="border-b border-line pb-2 last:border-0">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1.6fr)_minmax(0,0.6fr)_minmax(0,0.55fr)_minmax(0,0.75fr)_minmax(0,0.9fr)_minmax(0,0.85fr)_1.5rem] lg:items-start">
                  <Field label={`Group${i === 0 ? " *" : ""}`}>
                    <SearchSelect options={groups} value={l.groupId} onChange={(g) => setGroup(l, g)} placeholder="Group…" ariaLabel="Group" autoFocus={!wholesale && i === 0 && !initial.id} add={{ kind: "group", label: "group" }} />
                  </Field>
                  <Field label="Item (optional)" className="sm:col-span-2 lg:col-span-1">
                    <SearchSelect
                      options={itemOpts(l)}
                      value={itemValue(l) === "" && l.item.trim() ? -1e9 : itemValue(l)}
                      onChange={(id) => pickItem(l, id)}
                      emptyLabel="(no item)"
                      placeholder="Search item…"
                      ariaLabel="Item"
                      add={{ kind: "item", label: "item", defaults: l.groupId === "" ? undefined : { groupId: l.groupId }, onAdded: (r) => r.groupId && setItem({ ...l, groupId: l.groupId }, r.name, r) }}
                    />
                  </Field>
                  <Field label="Qty">
                    <input inputMode="decimal" value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} className={`${inputCls} text-right`} />
                  </Field>
                  <Field label="Unit">
                    <input value={l.unit} onChange={(e) => set(l.key, { unit: e.target.value })} placeholder="pcs" className={inputCls} />
                  </Field>
                  <Field label="Price ₹">
                    <input inputMode="decimal" value={l.rate} onChange={(e) => set(l.key, { rate: e.target.value })} className={`${inputCls} text-right`} />
                  </Field>
                  <Field label="Total ₹">
                    <input
                      inputMode="decimal"
                      value={auto ? String(t) : l.sales}
                      readOnly={auto}
                      title={auto ? "Qty × price" : undefined}
                      onChange={(e) => set(l.key, { sales: e.target.value })}
                      className={`${inputCls} text-right font-semibold ${auto ? "bg-tint" : ""}`}
                    />
                  </Field>
                  <Field label={mLabel}>
                    <input inputMode="decimal" value={l.m} onChange={(e) => set(l.key, { m: e.target.value })} className={`${inputCls} text-right`} />
                    <div className={`num mt-0.5 text-right text-[12px] ${p !== null && p < 0 ? "text-bad" : "text-mute"}`} title="Profit and margin %">
                      {p === null ? "Profit –" : `₹${fmt(p)} · ${t ? ((p / t) * 100).toFixed(1) : "0.0"}%`}
                    </div>
                  </Field>
                  <div className="flex items-start justify-end lg:pt-8">
                    {lines.length > 1 && (
                      <button type="button" aria-label="Remove line" title="Remove line" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="text-lg leading-none text-bad">
                        ×
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        <button type="button" className={`${btnGhost} mt-2`} onClick={() => setLines((ls) => [...ls, blank(Math.max(...ls.map((x) => x.key)) + 1)])}>
          + Add line
        </button>
        <div className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          <div>Sales <b className="num">₹{fmt(total)}</b></div>
          <div>Cost <b className="num">₹{fmt(cost)}</b></div>
          <div>Profit <b className={`num ${profit < 0 ? "text-bad" : ""}`}>₹{fmt(profit)}</b></div>
          <div>Margin <b className="num">{total ? ((profit / total) * 100).toFixed(1) : "0.0"}%</b></div>
        </div>
      </div>

      <div className="rounded-xl border border-line bg-white p-3">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <span className="font-semibold">{wholesale ? "Payment received" : "Payment breakup"}</span>
          {diff !== 0 && (
            <>
              {cashAcc && <button type="button" onClick={() => fillRest(cashAcc.id)} className="rounded-full border border-line px-2.5 py-1 text-[13px] font-semibold">Rest in {cashAcc.name}</button>}
              <button type="button" onClick={() => fillRest("credit")} className="rounded-full border border-line px-2.5 py-1 text-[13px] font-semibold">Rest on credit</button>
            </>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {accounts.map((a) => (
            <Field key={a.id} label={`${a.name}${a.type === "CASH" ? " (cash)" : " (bank)"}`}>
              <input inputMode="decimal" value={pay[a.id] ?? ""} onChange={(e) => setPay((p) => ({ ...p, [a.id]: e.target.value }))} className={`${inputCls} text-right`} />
            </Field>
          ))}
          <Field label={wholesale ? "Outstanding (credit)" : "Credit"}>
            <input inputMode="decimal" value={credit} onChange={(e) => setCredit(e.target.value)} className={`${inputCls} text-right ${n(credit) > 0 && partyId === "" ? "border-bad" : ""}`} />
          </Field>
        </div>
      </div>

      <div className="rounded-xl border border-line bg-white p-3">
        <Field label="Narration (optional, for the whole entry)">
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="Write the narration here, e.g. Khaad maal, Saify Mhow…" className={`${inputCls} min-h-20 py-2`} />
        </Field>
        <div className="mt-2 max-w-md">
          <SearchSelect
            options={myNarr.map((x) => ({ id: x.id, name: x.text }))}
            value=""
            onChange={(id) => {
              const x = myNarr.find((y) => y.id === id);
              if (x) addNarration(x.text);
            }}
            placeholder="Search saved narrations to add…"
            ariaLabel="Saved narration"
            add={{ kind: "narration", label: "narration", defaults: { channel: ch }, onAdded: (r) => !myNarr.some((y) => y.id === r.id) && addNarration(r.name) }}
          />
        </div>
        {myNarr.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-[12px] text-mute">Saved:</span>
            {myNarr.slice(0, 12).map((x) => (
              <button key={x.id} type="button" onClick={() => addNarration(x.text)} className="rounded-full border border-line px-2 py-0.5 text-[12px]">
                {x.text}
              </button>
            ))}
          </div>
        )}
        {note.trim() && note.trim().length <= 200 && !known.has(note.trim().toLowerCase()) && (
          <label className="mt-2 flex items-center gap-1 text-[12px] text-mute">
            <input type="checkbox" checked={saveNote} onChange={(e) => setSaveNote(e.target.checked)} /> Save this narration for next time
          </label>
        )}
      </div>

      <div className="sticky bottom-2 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-tint p-3">
        <div className="text-sm">
          <div>
            Total <span className="num text-lg font-bold">₹{fmt(total)}</span>
            <span className="ml-2 text-mute">paid ₹{fmt(paid)} · credit ₹{fmt(n(credit))}</span>
          </div>
          <div className={diff !== 0 || (n(credit) > 0 && partyId === "") ? "text-bad" : "text-good"}>
            {diff !== 0
              ? `Difference ₹${fmt(diff)}: cash + bank + credit must equal the sales value`
              : n(credit) > 0 && partyId === ""
                ? "Choose the customer the credit goes on"
                : "Payment matches the sales value"}
          </div>
        </div>
        <Submit busy={busy}>{initial.id ? "Save changes" : wholesale ? "Save wholesale sale" : "Save retail sales"}</Submit>
      </div>
    </form>
    </GroupsProvider>
  );
}
