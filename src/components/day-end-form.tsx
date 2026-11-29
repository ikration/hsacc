"use client";
import { useActionState, useState } from "react";
import { saveValueSale } from "@/lib/actions";
import { FormMessage, Submit, useKeepForm } from "./forms";
import { Field, inputCls, Section, SaveBar, btnBig, segWrap, segBtn, chipBtn } from "./ui";

type Opt = { id: number; name: string };
type Acc = { id: number; name: string; type: string };

const n = (s: string) => (s.trim() === "" || isNaN(Number(s)) ? 0 : Number(s));
const r2 = (x: number) => Math.round(x * 100) / 100;
const fmt = (x: number) => x.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Day-end retail total: the whole day's counter sales as one line (qty 1, price = the day's sales)
 * with the margin, for days when each sale wasn't written down. Saved as a normal retail sale by value.
 */
export function DayEndForm({ groups, accounts, today, lastGroupId }: { groups: Opt[]; accounts: Acc[]; today: string; lastGroupId: number | null }) {
  const [state, action, busy] = useActionState(saveValueSale, undefined);
  const onSubmit = useKeepForm(action);
  const [clientKey] = useState(() => crypto.randomUUID());
  const [date, setDate] = useState(today);
  const [groupId, setGroupId] = useState<number | "">(lastGroupId && groups.some((g) => g.id === lastGroupId) ? lastGroupId : groups.length === 1 ? groups[0].id : "");
  const [sales, setSales] = useState("");
  const [basis, setBasis] = useState<"amt" | "pct">("pct");
  const [m, setM] = useState("");
  const cash = accounts.find((a) => a.type === "CASH");
  const others = accounts.filter((a) => a.id !== cash?.id);
  const [pay, setPay] = useState<Record<number, string>>({});

  const total = r2(n(sales));
  const margin = r2(basis === "amt" ? n(m) : (total * n(m)) / 100);
  const cost = r2(total - margin);
  const inOthers = r2(others.reduce((a, o) => a + n(pay[o.id] ?? ""), 0));
  const inCash = r2(total - inOthers);
  const payments = [...(cash && inCash > 0 ? [{ accountId: cash.id, amount: String(inCash) }] : []), ...others.filter((o) => n(pay[o.id] ?? "") > 0).map((o) => ({ accountId: o.id, amount: String(n(pay[o.id])) }))];
  const problem = !groupId ? "Choose the group" : !(total > 0) ? "Type the day's sales amount" : m.trim() === "" ? "Type the margin" : margin > total ? "Margin is more than the sales" : inCash < 0 ? "Bank / UPI is more than the total" : !cash && inCash > 0 ? "Put the rest in a bank account" : "";

  const payload = JSON.stringify({
    clientKey,
    channel: "RETAIL",
    date,
    partyId: null,
    note: "Day-end retail total",
    lines: [{ groupId, item: "Full day sales", qty: "1", unit: "", rate: String(total), narration: "Full day sales", sales: String(total), cost: String(cost) }],
    payments,
    credit: "0",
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
          <Field label="Full day's sales ₹" className="sm:col-span-2">
            <input inputMode="decimal" autoFocus value={sales} onChange={(e) => setSales(e.target.value)} placeholder="e.g. 12500" className={`${inputCls} num text-right text-lg font-semibold`} />
          </Field>
        </div>
        <div className="mt-3">
          <div className="mb-1.5 text-[13px] font-medium text-mute">Group</div>
          <div className="flex flex-wrap gap-2">
            {groups.map((g) => (
              <button key={g.id} type="button" aria-pressed={groupId === g.id} onClick={() => setGroupId(g.id)} className={chipBtn(groupId === g.id)}>
                {groupId === g.id ? "✓ " : ""}{g.name}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <Field label={basis === "pct" ? "Margin % (on sales)" : "Margin ₹"} className="sm:col-span-2">
            <div className="flex gap-2">
              <input inputMode="decimal" value={m} onChange={(e) => setM(e.target.value)} placeholder={basis === "pct" ? "e.g. 15" : "e.g. 1800"} className={`${inputCls} num text-right`} />
              <div className={segWrap} role="radiogroup" aria-label="Margin as">
                <button type="button" role="radio" aria-checked={basis === "pct"} className={segBtn(basis === "pct")} onClick={() => setBasis("pct")}>%</button>
                <button type="button" role="radio" aria-checked={basis === "amt"} className={segBtn(basis === "amt")} onClick={() => setBasis("amt")}>₹</button>
              </div>
            </div>
          </Field>
          <div className="rounded-[10px] bg-bg px-3 py-2 text-[13px] text-mute">
            Profit <b className="num text-ink">₹{fmt(margin)}</b>
            <br />
            Cost <span className="num">₹{fmt(cost)}</span>
            {total > 0 && <> · {fmt(r2((margin / total) * 100))}%</>}
          </div>
        </div>
      </Section>

      <Section title="Money received">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {others.map((a) => (
            <Field key={a.id} label={`${a.name} (bank / UPI)`}>
              <input inputMode="decimal" value={pay[a.id] ?? ""} onChange={(e) => setPay((p) => ({ ...p, [a.id]: e.target.value }))} placeholder="0" className={`${inputCls} text-right`} />
            </Field>
          ))}
          {cash && (
            <Field label={`${cash.name} (cash, the rest)`}>
              <div className={`num flex min-h-11 items-center justify-end rounded-[10px] bg-bg px-3 font-semibold ${inCash < 0 ? "text-bad" : ""}`}>₹{fmt(inCash)}</div>
            </Field>
          )}
        </div>
      </Section>

      <SaveBar
        summary={
          <>
            <div className="text-mute">Day total <span className="num ml-1 text-xl font-bold text-ink">₹{fmt(total)}</span></div>
            <div className={`text-[13px] ${problem ? "text-bad" : "text-good"}`}>{problem || `Profit ₹${fmt(margin)} · cash ₹${fmt(inCash)}${inOthers ? ` · bank ₹${fmt(inOthers)}` : ""}`}</div>
          </>
        }
      >
        <Submit busy={busy} className={btnBig}>Save day total</Submit>
      </SaveBar>
    </form>
  );
}
