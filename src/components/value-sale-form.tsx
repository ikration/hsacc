"use client";
import { useActionState, useMemo, useState } from "react";
import { saveValueSale } from "@/lib/actions";
import { FormMessage, Submit, useKeepForm } from "./forms";
import { Field, inputCls, btnGhost } from "./ui";

type Opt = { id: number; name: string };
type Acc = { id: number; name: string; type: string };
export type LedgerOpt = { id: number; name: string; channel: string | null; groupId: number | null };
export type NarrationOpt = { id: number; text: string; channel: string | null; groupId: number | null };
type Basis = "margin" | "cost" | "pct";
type Line = { key: number; groupId: number | ""; ledgerId: number | ""; ledgerAuto: boolean; narration: string; save: boolean; sales: string; m: string };

const n = (s: string) => (s.trim() === "" || isNaN(Number(s)) ? 0 : Number(s));
const r2 = (x: number) => Math.round(x * 100) / 100;
const fmt = (x: number) => x.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export type ValueSaleInitial = {
  id?: number;
  channel: "RETAIL" | "WHOLESALE";
  date: string;
  partyId: number | null;
  note: string;
  lines: { groupId: number; ledgerId: number | null; narration: string; sales: string; cost: string }[];
  payments: { accountId: number; amount: string }[];
  credit: string;
};

export function ValueSaleForm({ groups, ledgers, narrations, customers, accounts, initial }: { groups: Opt[]; ledgers: LedgerOpt[]; narrations: NarrationOpt[]; customers: Opt[]; accounts: Acc[]; initial: ValueSaleInitial }) {
  const [state, action, busy] = useActionState(saveValueSale, undefined);
  const onSubmit = useKeepForm(action);
  const [clientKey] = useState(() => crypto.randomUUID());
  const ch = initial.channel;
  const wholesale = ch === "WHOLESALE";
  const [date, setDate] = useState(initial.date);
  const [partyId, setPartyId] = useState<number | "">(initial.partyId ?? "");
  const [note, setNote] = useState(initial.note);
  const [basis, setBasis] = useState<Basis>("margin");
  const myLedgers = ledgers.filter((l) => !l.channel || l.channel === ch);
  const ledgerFor = (g: number | "") => myLedgers.find((l) => l.groupId !== null && l.groupId === g)?.id ?? myLedgers.find((l) => l.groupId === null && l.channel === ch)?.id ?? "";
  const blank = (key: number): Line => ({ key, groupId: "", ledgerId: ledgerFor(""), ledgerAuto: true, narration: "", save: false, sales: "", m: "" });
  const [lines, setLines] = useState<Line[]>(() =>
    initial.lines.length
      ? initial.lines.map((l, i) => ({ key: i, groupId: l.groupId, ledgerId: l.ledgerId ?? "", ledgerAuto: false, narration: l.narration, save: false, sales: l.sales, m: String(r2(n(l.sales) - n(l.cost))) }))
      : [blank(0)],
  );
  const [pay, setPay] = useState<Record<number, string>>(() => Object.fromEntries(initial.payments.map((p) => [p.accountId, p.amount])));
  const [credit, setCredit] = useState(initial.credit);

  const myNarr = useMemo(() => narrations.filter((x) => !x.channel || x.channel === ch), [narrations, ch]);
  const costOf = (l: Line) => {
    const s = n(l.sales);
    if (l.m.trim() === "") return null;
    return r2(basis === "margin" ? s - n(l.m) : basis === "cost" ? n(l.m) : s * (1 - n(l.m) / 100));
  };
  const set = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const setGroup = (l: Line, g: number | "") => set(l.key, { groupId: g, ...(l.ledgerAuto ? { ledgerId: ledgerFor(g) } : {}) });
  const setNarration = (l: Line, text: string) => {
    const t = myNarr.find((x) => x.text.toLowerCase() === text.trim().toLowerCase());
    const patch: Partial<Line> = { narration: text };
    if (t?.groupId && l.groupId === "") Object.assign(patch, { groupId: t.groupId, ...(l.ledgerAuto ? { ledgerId: ledgerFor(t.groupId) } : {}) });
    set(l.key, patch);
  };
  const changeBasis = (b: Basis) => {
    // keep the same cost when switching how it's typed
    setLines((ls) =>
      ls.map((l) => {
        const c = costOf(l);
        if (c === null) return l;
        const s = n(l.sales);
        return { ...l, m: String(b === "margin" ? r2(s - c) : b === "cost" ? c : s ? r2(((s - c) / s) * 100) : 0) };
      }),
    );
    setBasis(b);
  };

  const used = lines.filter((l) => l.groupId !== "" || n(l.sales) || l.narration.trim() || l.m.trim());
  const total = r2(used.reduce((a, l) => a + n(l.sales), 0));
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
    lines: used.map((l) => ({ groupId: l.groupId, ledgerId: l.ledgerId === "" ? null : l.ledgerId, narration: l.narration.trim(), sales: l.sales || "0", cost: String(costOf(l) ?? n(l.sales)), saveTemplate: l.save })),
    payments: Object.entries(pay).filter(([, v]) => n(v) > 0).map(([accountId, amount]) => ({ accountId: Number(accountId), amount })),
    credit: credit || "0",
  });
  const mLabel = basis === "margin" ? "Margin ₹" : basis === "cost" ? "Cost ₹" : "Margin %";
  const cashAcc = accounts.find((a) => a.type === "CASH");

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="data" value={payload} />
      <FormMessage state={state} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Date">
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} required />
        </Field>
        <Field label={wholesale ? "Customer (required)" : "Customer (only if some is on credit)"} className="sm:col-span-2">
          <select value={partyId} onChange={(e) => setPartyId(e.target.value ? Number(e.target.value) : "")} className={inputCls} required={wholesale} autoFocus={wholesale}>
            <option value="">{wholesale ? "Choose customer…" : "Walk-in / counter"}</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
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
            const p = c === null ? null : r2(n(l.sales) - c);
            const list = myNarr.filter((x) => !x.groupId || l.groupId === "" || x.groupId === l.groupId);
            return (
              <div key={l.key} className="grid grid-cols-2 gap-2 border-b border-line pb-2 last:border-0 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1.1fr)_minmax(0,1.8fr)_minmax(0,0.9fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_auto] lg:items-end">
                <Field label={`Group${i === 0 ? " *" : ""}`}>
                  <select value={l.groupId} onChange={(e) => setGroup(l, e.target.value ? Number(e.target.value) : "")} className={`${inputCls} ${l.groupId === "" ? "text-mute" : ""}`} autoFocus={!wholesale && i === 0 && !initial.id}>
                    <option value="">Group…</option>
                    {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                </Field>
                <Field label="Ledger">
                  <select value={l.ledgerId} onChange={(e) => set(l.key, { ledgerId: e.target.value ? Number(e.target.value) : "", ledgerAuto: false })} className={inputCls}>
                    <option value="">–</option>
                    {myLedgers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                </Field>
                <Field label="Narration" className="col-span-2 lg:col-span-1">
                  <input list={`narr-${l.key}`} value={l.narration} onChange={(e) => setNarration(l, e.target.value)} placeholder="Pick or type, e.g. Khaad maal" className={inputCls} />
                  <datalist id={`narr-${l.key}`}>{list.map((x) => <option key={x.id} value={x.text} />)}</datalist>
                  {l.narration.trim() && !known.has(l.narration.trim().toLowerCase()) && (
                    <label className="mt-1 flex items-center gap-1 text-[12px] text-mute">
                      <input type="checkbox" checked={l.save} onChange={(e) => set(l.key, { save: e.target.checked })} /> Save this narration for next time
                    </label>
                  )}
                </Field>
                <Field label="Sales value ₹">
                  <input inputMode="decimal" value={l.sales} onChange={(e) => set(l.key, { sales: e.target.value })} className={`${inputCls} text-right font-semibold`} />
                </Field>
                <Field label={mLabel}>
                  <input inputMode="decimal" value={l.m} onChange={(e) => set(l.key, { m: e.target.value })} className={`${inputCls} text-right`} />
                </Field>
                <Field label="Profit">
                  <div className={`num flex min-h-11 items-center justify-end rounded-lg bg-tint px-3 text-sm ${p !== null && p < 0 ? "text-bad" : ""}`}>
                    {p === null ? "–" : `${fmt(p)}${n(l.sales) ? ` · ${((p / n(l.sales)) * 100).toFixed(1)}%` : ""}`}
                  </div>
                </Field>
                <div className="col-span-2 flex justify-end lg:col-span-1 lg:pb-2">
                  {lines.length > 1 && (
                    <button type="button" aria-label="Remove line" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="text-sm text-bad">
                      Remove
                    </button>
                  )}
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

      <Field label="Remarks (optional)">
        <input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
      </Field>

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
  );
}
