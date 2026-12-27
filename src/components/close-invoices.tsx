"use client";
import { useActionState, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { markInvoicesReceived } from "@/lib/actions";
import { FormMessage, Submit, useKeepForm } from "./forms";
import { btnGhost, Empty, inputCls } from "./ui";

export type CloseGroup = {
  /** 0: sales without a party */
  partyId: number;
  name: string;
  /** what the party owes in its account now */
  owes: number | null;
  /** amount: still due, or what was closed */
  invoices: { id: number; number: string; date: string; total: number; amount: number; closedOn: string | null }[];
};

const fmt = (x: number) => "₹" + x.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (d: string) => d.split("-").reverse().join("-");
const count = (n: number) => `${n} invoice${n === 1 ? "" : "s"}`;
const add = (xs: { amount: number }[]) => Math.round(xs.reduce((a, x) => a + x.amount, 0) * 100) / 100;

/** A tick box that shows a dash when only some are ticked. */
function Tick({ on, some, label, onChange }: { on: boolean; some?: boolean; label: string; onChange: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !on && !!some;
  }, [on, some]);
  return <input ref={ref} type="checkbox" aria-label={label} checked={on} onChange={onChange} className="size-4.5 shrink-0 accent-navy" />;
}

/** Unpaid invoices by party with ticks, to close as received; or (closed) those closed before, to reopen. */
export function CloseInvoices({ groups, closed, today, oneParty }: { groups: CloseGroup[]; closed: boolean; today: string; oneParty: boolean }) {
  const [upto, setUpto] = useState(today);
  const [find, setFind] = useState("");
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [open, setOpen] = useState<Set<number>>(new Set(groups.length === 1 ? [groups[0].partyId] : []));
  const [ask, setAsk] = useState(false);
  const [state, action, busy] = useActionState(markInvoicesReceived, undefined);
  const onSubmit = useKeepForm(action);
  // the router now and then drops the refresh after a save, so the saved ones are taken off the list here
  const [done, setDone] = useState<Set<number>>(new Set());
  const sent = useRef<number[]>([]);
  useEffect(() => {
    if (!state) return;
    setAsk(false);
    if (!state.ok) return;
    setTicked(new Set());
    setDone((d) => new Set([...d, ...sent.current]));
  }, [state]);

  const q = find.trim().toLowerCase();
  const shown = groups
    .map((g) => ({ ...g, invoices: g.invoices.filter((i) => !done.has(i.id) && (!upto || i.date <= upto) && (!q || g.name.toLowerCase().includes(q) || i.number.toLowerCase().includes(q))) }))
    .filter((g) => g.invoices.length);
  const all = shown.flatMap((g) => g.invoices);
  // only what is on screen is ever sent
  const chosen = all.filter((i) => ticked.has(i.id));
  const set = (ids: number[], on: boolean) => {
    const next = new Set(ticked);
    for (const id of ids) if (on) next.add(id); else next.delete(id);
    setTicked(next);
    setAsk(false);
  };
  const flip = (id: number) => {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    setOpen(next);
  };

  return (
    <form onSubmit={(e) => { sent.current = chosen.map((i) => i.id); onSubmit(e); }} className="max-w-3xl">
      <input type="hidden" name="data" value={JSON.stringify({ ids: chosen.map((i) => i.id), reopen: closed })} />
      <p className="mb-3 text-sm text-mute">
        {closed
          ? "These show as paid without a receipt. Tick any closed by mistake and reopen them."
          : "Tick the invoices whose money you already received. They stop showing as unpaid. No receipt is made, and cash, bank and the party's balance stay as they are."}
      </p>
      <div className="mb-3 empty:hidden"><FormMessage state={state} /></div>
      {groups.every((g) => g.invoices.every((i) => done.has(i.id))) ? (
        <Empty>{closed ? "No invoice has been closed as received." : "Every invoice is paid or closed."}</Empty>
      ) : (
        <>
          <div className="mb-3 grid grid-cols-2 gap-2 sm:flex">
            <label className="flex flex-col text-[12.5px] font-medium text-mute">Invoices dated up to<input type="date" value={upto} onChange={(e) => { setUpto(e.target.value); setAsk(false); }} className={`${inputCls} mt-1 sm:w-44!`} /></label>
            <label className="flex flex-col text-[12.5px] font-medium text-mute">{oneParty ? "Invoice no." : "Party or invoice no."}<input value={find} onChange={(e) => { setFind(e.target.value); setAsk(false); }} className={`${inputCls} mt-1 sm:w-60!`} /></label>
          </div>
          {shown.length === 0 ? (
            <Empty>No invoice matches. Change the date or the name.</Empty>
          ) : (
            <div className="overflow-hidden rounded-xl border border-line bg-white">
              <label className="flex min-h-12 cursor-pointer items-center gap-3 border-b border-line bg-[#fafbfc] px-3 text-sm font-semibold">
                <Tick on={chosen.length === all.length} some={chosen.length > 0} label="Select all" onChange={() => set(all.map((i) => i.id), chosen.length !== all.length)} />
                <span className="flex-1">Select all {count(all.length)}</span>
                <span className="num">{fmt(add(all))}</span>
              </label>
              <ul className="divide-y divide-line">
                {shown.map((g) => {
                  const ids = g.invoices.map((i) => i.id);
                  const n = ids.filter((id) => ticked.has(id)).length;
                  const isOpen = open.has(g.partyId);
                  return (
                    <li key={g.partyId}>
                      <div className="flex min-h-14 items-center gap-3 px-3">
                        <Tick on={n === ids.length} some={n > 0} label={`All invoices of ${g.name}`} onChange={() => set(ids, n !== ids.length)} />
                        <button type="button" onClick={() => flip(g.partyId)} aria-expanded={isOpen} className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left">
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[15px] font-medium">{g.name}</span>
                            <span className="num block text-[12.5px] whitespace-normal! text-mute">{count(ids.length)}{g.owes !== null && ` · Account ${g.owes > 0 ? `due ${fmt(g.owes)}` : "clear"}`}</span>
                          </span>
                          <span className="num shrink-0 text-right text-[15px] font-semibold">{fmt(add(g.invoices))}<span className="block text-[12.5px] font-semibold text-navy">{isOpen ? "Hide" : "Show"}</span></span>
                        </button>
                      </div>
                      {isOpen && (
                        <ul className="border-t border-line bg-[#fafbfc]">
                          {g.invoices.map((i) => (
                            <li key={i.id} className="flex min-h-12 items-center gap-3 py-1 pr-3 pl-10">
                              <Tick on={ticked.has(i.id)} label={i.number} onChange={() => set([i.id], !ticked.has(i.id))} />
                              <span className="min-w-0 flex-1 text-sm">
                                <Link className="font-medium text-navy" href={`/sales/${i.id}`}>{i.number}</Link> <span className="num text-mute">· {day(i.date)}{i.closedOn && closed ? ` · closed ${day(i.closedOn)}` : ""}</span>
                              </span>
                              <span className="num text-right text-sm font-medium">{fmt(i.amount)}{i.amount < i.total && <span className="block text-[12px] font-normal text-mute">of {fmt(i.total)}</span>}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          <div className="sticky bottom-16 z-10 mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-white p-3 shadow-[0_2px_10px_rgba(16,24,40,.08)] md:bottom-3">
            <span className="num min-w-52 flex-1 text-sm whitespace-normal!">
              {!chosen.length ? <span className="text-mute">Nothing ticked yet</span> : ask ? <b>{closed ? `Make ${count(chosen.length)} due again?` : `Close ${count(chosen.length)} of ${fmt(add(chosen))} as received?`}</b> : <><b>{count(chosen.length)}</b> ticked · <b>{fmt(add(chosen))}</b></>}
            </span>
            {ask && chosen.length > 0 ? (
              <>
                <Submit busy={busy}>{closed ? "Yes, reopen" : "Yes, close them"}</Submit>
                <button type="button" className={btnGhost} onClick={() => setAsk(false)}>Cancel</button>
              </>
            ) : (
              <button type="button" className={btnGhost} disabled={!chosen.length} onClick={() => setAsk(true)}>{closed ? "Reopen" : "Close as received"}</button>
            )}
          </div>
        </>
      )}
    </form>
  );
}

/** On one invoice's page: mark it as received, or due again. */
export function MarkReceived({ id, closed, text }: { id: number; closed: boolean; text: string }) {
  const [ask, setAsk] = useState(false);
  const [state, action, busy] = useActionState(markInvoicesReceived, undefined);
  const onSubmit = useKeepForm(action);
  useEffect(() => {
    if (state?.error) setAsk(false);
    // loads the page again itself: router.refresh() is dropped now and then and it kept showing the old due
    if (state?.ok) window.location.reload();
  }, [state]);
  return (
    <form onSubmit={onSubmit} className="no-print mb-4 flex flex-wrap items-center gap-2 text-sm">
      <input type="hidden" name="data" value={JSON.stringify({ ids: [id], reopen: closed })} />
      {state?.error && <FormMessage state={state} />}
      <span className="text-mute">{ask && !closed ? "It will show as paid. No receipt is made; cash, bank and the party's balance stay as they are." : text}</span>
      {ask ? (
        <>
          <Submit busy={busy || !!state?.ok}>{closed ? "Yes, make it due again" : "Yes, mark as received"}</Submit>
          <button type="button" className={btnGhost} onClick={() => setAsk(false)}>Cancel</button>
        </>
      ) : (
        <button type="button" className={btnGhost} onClick={() => setAsk(true)}>{closed ? "Reopen" : "Mark as received"}</button>
      )}
    </form>
  );
}
