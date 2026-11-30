"use client";
import { useActionState, useState } from "react";
import { saveValueSale } from "@/lib/actions";
import { costInputFrom, EMPTY_COST, lineCost, lineFigures, type CostInput } from "@/lib/margin";
import { DAY_END_ITEM, wholesaleNote } from "@/lib/day-end";
import { FormMessage, Submit, useKeepForm } from "./forms";
import { CostMarginFields } from "./cost-margin";
import { Field, inputCls, Section, SaveBar, btnBig, chipBtn } from "./ui";
import { Icon } from "./icons";

type Opt = { id: number; name: string };
type Acc = { id: number; name: string; type: string };
export type WholesaleDayEndInitial = { id: number; date: string; groupId: number; sales: string; cost: number | null; notes: string; payments: { accountId: number; amount: string }[] };

const n = (s: string) => (s.trim() === "" || isNaN(Number(s.replace(/,/g, ""))) ? 0 : Number(s.replace(/,/g, "")));
const r2 = (x: number) => Math.round(x * 100) / 100;
const fmt = (x: number) => x.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Wholesale day-end total: the whole day's wholesale sales (all parties together) in one entry, like
 * the retail day-end total. Cost / margin is optional: left empty it is saved as Cost pending, never
 * as zero cost. Money received is optional too: usually wholesale money comes in later as receipts
 * from each party, so by default nothing is added to cash or bank.
 */
export function WholesaleDayEndForm({ groups, accounts, today, lastGroupId, initial, sameDay }: { groups: Opt[]; accounts: Acc[]; today: string; lastGroupId: number | null; initial?: WholesaleDayEndInitial; sameDay?: { date: string; count: number; total: string }[] }) {
  const [state, action, busy] = useActionState(saveValueSale, undefined);
  const onSubmit = useKeepForm(action);
  const [clientKey] = useState(() => crypto.randomUUID());
  const [date, setDate] = useState(initial?.date ?? today);
  const [groupId, setGroupId] = useState<number | "">(initial?.groupId ?? (lastGroupId && groups.some((g) => g.id === lastGroupId) ? lastGroupId : groups.length === 1 ? groups[0].id : ""));
  const [sales, setSales] = useState(initial?.sales ?? "");
  const [cost, setCost] = useState<CostInput>(() => (initial ? { ...costInputFrom(initial.cost, null), per: "line" } : { ...EMPTY_COST, per: "line" }));
  const [costOpen, setCostOpen] = useState(initial?.cost != null);
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [pay, setPay] = useState<Record<number, string>>(() => Object.fromEntries((initial?.payments ?? []).map((p) => [p.accountId, p.amount])));
  const [payOpen, setPayOpen] = useState(!!initial?.payments.length);

  const total = r2(n(sales));
  const lineC = total > 0 ? lineCost(total, null, cost) : null;
  const f = lineFigures(total, lineC);
  const received = r2(accounts.reduce((a, o) => a + n(pay[o.id] ?? ""), 0));
  const notReceived = r2(total - received);
  const payments = accounts.filter((o) => n(pay[o.id] ?? "") > 0).map((o) => ({ accountId: o.id, amount: String(r2(n(pay[o.id]))) }));
  const other = sameDay?.find((x) => x.date === date);
  const problem = !groupId
    ? "Choose the group"
    : !(total > 0)
      ? "Type the day's wholesale sales"
      : lineC !== null && lineC < 0
        ? "The margin is more than the sales"
        : lineC !== null && lineC > total
          ? "Cost is more than the sales (a loss); check it"
          : notReceived < 0
            ? "Money received is more than the sales"
            : "";

  const payload = JSON.stringify({
    id: initial?.id ?? null,
    clientKey: initial ? undefined : clientKey,
    channel: "WHOLESALE",
    date,
    partyId: null,
    note: wholesaleNote(notes),
    lines: [{ groupId, item: DAY_END_ITEM, qty: "1", unit: "", rate: String(total), narration: "Full day wholesale sales", sales: String(total), cost: lineC === null ? null : String(lineC) }],
    payments,
    credit: String(Math.max(0, notReceived)),
  });

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="data" value={payload} />
      <FormMessage state={state} />
      <Section>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Date">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} required />
          </Field>
          <Field label="Wholesale sales amount ₹" className="sm:col-span-2">
            <input inputMode="decimal" autoFocus={!initial} value={sales} onChange={(e) => setSales(e.target.value)} placeholder="e.g. 48500" className={`${inputCls} num text-right text-lg font-semibold`} />
          </Field>
        </div>
        {other && other.count > 0 && (
          <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
            {other.count} wholesale invoice{other.count === 1 ? "" : "s"} ({other.total}) {other.count === 1 ? "is" : "are"} already entered for this date. The day-end total should only cover wholesale sales that are not entered as invoices, so nothing is counted twice.
          </p>
        )}
        <div className="mt-3">
          <div className="mb-1.5 text-[13px] font-medium text-mute">Group</div>
          <div className="flex flex-wrap gap-2">
            {groups.map((g) => (
              <button key={g.id} type="button" aria-pressed={groupId === g.id} onClick={() => setGroupId(g.id)} className={chipBtn(groupId === g.id)}>
                {groupId === g.id ? "✓ " : ""}
                {g.name}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-4">
          <CostMarginFields sales={total} qty={null} value={cost} onChange={setCost} open={costOpen} onToggle={setCostOpen} />
        </div>
        <Field label="Notes (optional)" className="mt-3">
          <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} placeholder="e.g. 6 parties, Khaad maal mostly" className={inputCls} />
        </Field>
      </Section>

      <div className="overflow-hidden rounded-xl border border-line bg-white">
        <button type="button" onClick={() => setPayOpen(!payOpen)} aria-expanded={payOpen} className="flex min-h-12 w-full items-center gap-2 px-3.5 text-left">
          <Icon name="chevron" className={`size-4 shrink-0 text-mute transition-transform ${payOpen ? "rotate-90" : ""}`} />
          <span className="flex-1 text-[14px] font-semibold">Money received with these sales <span className="font-normal text-mute">(optional)</span></span>
          <span className="num text-[13px] text-mute">{received > 0 ? `₹${fmt(received)}` : "None"}</span>
        </button>
        {payOpen && (
          <div className="space-y-3 border-t border-line p-3.5">
            <p className="text-[13px] text-mute">Only cash or bank received on the spot that is <b>not</b> entered as a receipt from the party. Leave empty when each party&apos;s payment is entered as a receipt.</p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {accounts.map((a) => (
                <Field key={a.id} label={a.name}>
                  <input inputMode="decimal" value={pay[a.id] ?? ""} onChange={(e) => setPay((p) => ({ ...p, [a.id]: e.target.value }))} placeholder="0" className={`${inputCls} text-right`} />
                </Field>
              ))}
            </div>
          </div>
        )}
      </div>

      <SaveBar
        summary={
          <>
            <div className="text-mute">
              Wholesale day total <span className="num ml-1 text-xl font-bold text-ink">₹{fmt(total)}</span>
            </div>
            <div className={`text-[13px] ${problem ? "text-bad" : f.pending ? "text-amber-700" : "text-good"}`}>
              {problem || (f.pending ? "Margin: Cost pending (not counted as profit)" : `${f.profit! < 0 ? "Loss" : "Margin"} ₹${fmt(Math.abs(f.profit!))}${f.marginPct !== null ? ` · ${f.marginPct.toFixed(1)}%` : ""}`)}
            </div>
          </>
        }
      >
        <Submit busy={busy} className={btnBig}>
          {initial ? "Save changes" : "Save wholesale total"}
        </Submit>
      </SaveBar>
    </form>
  );
}
