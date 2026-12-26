"use client";
import { useActionState, useEffect, useState } from "react";
import { matchReceipts, settleReceipt } from "@/lib/actions";
import { oldestFirst, pickedTotal, pickProblem, picksToList, togglePick, type PickInvoice, type Picks } from "@/lib/settle-pick";
import { FormMessage, Submit, useKeepForm } from "./forms";
import { btnGhost, inputCls } from "./ui";

const fmt = (x: number) => "₹" + x.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (d: string) => d.split("-").reverse().join("-");
const linkBtn = "text-[13px] font-semibold text-navy hover:underline disabled:text-mute disabled:no-underline";

/** Unpaid invoices of a party with a tick and an amount each: what a receipt was received against. */
export function InvoicePicker({ invoices, picks, setPicks, amount, amountTyped }: { invoices: PickInvoice[]; picks: Picks; setPicks: (p: Picks) => void; amount: number; amountTyped: boolean }) {
  const total = pickedTotal(picks);
  const left = Math.round((amount - total) * 100) / 100;
  const problem = pickProblem(invoices, picks, amount, fmt);
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <span className="text-[13px] font-medium text-mute">Against invoices</span>
        <span className="flex gap-4">
          {total > 0 && <button type="button" className={linkBtn} onClick={() => setPicks({})}>Clear</button>}
          <button type="button" className={linkBtn} disabled={!amount} title={amount ? undefined : "Type the amount first"} onClick={() => setPicks(oldestFirst(invoices, amount))}>Oldest first</button>
        </span>
      </div>
      <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-[10px] border border-line">
        {invoices.map((i) => {
          const on = i.id in picks;
          const full = !on && amountTyped && left <= 0;
          return (
            <li key={i.id} className={`flex min-h-13 items-center gap-3 px-3 py-1.5 ${on ? "bg-tint" : ""} ${full ? "opacity-50" : ""}`}>
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-1">
                <input type="checkbox" className="size-4.5 shrink-0 accent-navy" checked={on} disabled={full} onChange={() => setPicks(togglePick(picks, i, amountTyped ? amount : null))} />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold">{i.number} <span className="font-normal text-mute">· {day(i.date)}</span></span>
                  <span className="num block text-[12.5px] text-mute">Due {fmt(i.due)}{i.due < i.amount ? ` of ${fmt(i.amount)}` : ""}</span>
                </span>
              </label>
              {on && <input inputMode="decimal" aria-label={`Amount against ${i.number}`} value={picks[i.id]} onChange={(e) => setPicks({ ...picks, [i.id]: e.target.value })} className={`${inputCls} num w-26! shrink-0 sm:w-32! text-right`} />}
            </li>
          );
        })}
      </ul>
      {problem ? (
        <p role="alert" className="mt-1.5 text-[13px] text-danger">{problem}</p>
      ) : amount > 0 ? (
        <p className="num mt-1.5 flex flex-wrap justify-between gap-x-3 text-[13px]">
          <span className="text-mute">Against invoices <b className="text-ink">{fmt(total)}</b></span>
          {left > 0 ? <span className="font-medium text-amber-700">{fmt(left)} on account, no invoice</span> : <span className="font-medium text-good">All of it matched</span>}
        </p>
      ) : (
        <p className="mt-1.5 text-[13px] text-mute">Tick the invoices this money is for, or type the amount first.</p>
      )}
    </div>
  );
}

/** On a saved receipt: change which invoices it was for. The receipt itself stays as it is. */
export function SettleForm({ id, amount, invoices, initial }: { id: number; amount: number; invoices: PickInvoice[]; initial: Picks }) {
  const [open, setOpen] = useState(false);
  const [picks, setPicks] = useState<Picks>(initial);
  const [state, action, busy] = useActionState(settleReceipt, undefined);
  const onSubmit = useKeepForm(action);
  useEffect(() => {
    if (state?.ok) setOpen(false);
  }, [state]);
  if (!open)
    return (
      <div className="no-print mt-3 space-y-2">
        {state?.ok && <FormMessage state={state} />}
        <button type="button" className={btnGhost} onClick={() => { setPicks(initial); setOpen(true); }}>{Object.keys(initial).length ? "Change invoices" : "Settle against invoices"}</button>
      </div>
    );
  return (
    <form onSubmit={onSubmit} className="no-print mt-3 max-w-xl space-y-3 rounded-xl border border-line bg-white p-4">
      <input type="hidden" name="data" value={JSON.stringify({ id, settle: picksToList(picks) })} />
      {state?.error && <FormMessage state={state} />}
      <InvoicePicker invoices={invoices} picks={picks} setPicks={setPicks} amount={amount} amountTyped />
      <div className="flex gap-2">
        <Submit busy={busy}>Save invoices</Submit>
        <button type="button" className={btnGhost} onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  );
}

/** Matches receipts already saved without an invoice, oldest invoice first: one party, or every party. */
export function MatchButton({ partyId, label }: { partyId?: number; label: string }) {
  const [ask, setAsk] = useState(false);
  const [state, action, busy] = useActionState(matchReceipts, undefined);
  const onSubmit = useKeepForm(action);
  useEffect(() => {
    if (state) setAsk(false);
  }, [state]);
  return (
    <form onSubmit={onSubmit} className="no-print space-y-2">
      <input type="hidden" name="partyId" value={partyId ?? ""} />
      <FormMessage state={state} />
      {ask ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>Money on account goes to the oldest unpaid invoices{partyId ? "" : " of every party"}. Balances don&apos;t change, and each receipt can be changed later.</span>
          <Submit busy={busy}>Yes, match</Submit>
          <button type="button" className={btnGhost} onClick={() => setAsk(false)}>Cancel</button>
        </div>
      ) : (
        <button type="button" className={btnGhost} onClick={() => setAsk(true)}>{label}</button>
      )}
    </form>
  );
}
