import { useEffect, useState } from "react";
import { api, type Against } from "./api";
import { cleanNum, dateText, money } from "./format";
import { oldestFirst, picksFrom, pickedTotal, pickProblem, picksToList, togglePick, type PickInvoice, type Picks } from "./settle-pick";
import { Sheet, Spinner, useUi } from "./ui";
import { Icon } from "./icons";

const FIRST = 5;

/** A party's unpaid invoices, oldest first. null while loading; empty when there are none (or an older portal). */
export function useInvoices(partyId: number | null, receiptId?: number) {
  const [got, setGot] = useState<{ party: number; rows: PickInvoice[] } | null>(null);
  useEffect(() => {
    if (!partyId) return;
    let on = true;
    setGot(null);
    api<{ rows: PickInvoice[] }>(`/money/invoices?party=${partyId}${receiptId ? `&receipt=${receiptId}` : ""}`).then(
      (r) => on && setGot({ party: partyId, rows: r.rows }),
      () => on && setGot({ party: partyId, rows: [] }),
    );
    return () => {
      on = false;
    };
  }, [partyId, receiptId]);
  return partyId && got?.party === partyId ? got.rows : null;
}

/** Unpaid invoices with a tick and an amount each: what the money was received against. */
export function InvoicePick({ invoices, picks, setPicks, amount, amountTyped }: { invoices: PickInvoice[]; picks: Picks; setPicks: (p: Picks) => void; amount: number; amountTyped: boolean }) {
  const [all, setAll] = useState(false);
  const total = pickedTotal(picks);
  const left = Math.round((amount - total) * 100) / 100;
  const problem = pickProblem(invoices, picks, amount, money);
  const shown = all ? invoices : invoices.filter((x, n) => n < FIRST || x.id in picks);
  return (
    <div className="inv-pick">
      <div className="inv-h">
        <span>Against invoices</span>
        {total > 0 && <button type="button" className="link small" onClick={() => setPicks({})}>Clear</button>}
        {amount > 0 && <button type="button" className="link small" onClick={() => setPicks(oldestFirst(invoices, amount))}>Oldest first</button>}
      </div>
      <ul>
        {shown.map((x) => {
          const on = x.id in picks;
          const full = !on && amountTyped && left <= 0;
          return (
            <li key={x.id} className={(on ? "on" : "") + (full ? " full" : "")}>
              <button type="button" role="checkbox" aria-checked={on} aria-label={`${x.number}, due ${money(x.due)}`} disabled={full} onClick={() => setPicks(togglePick(picks, x, amountTyped ? amount : null))}>
                <span className="inv-tick">{on && <Icon name="check" size={15} stroke={3} />}</span>
                <span className="inv-t">
                  <b>{x.number}</b>
                  <small>{on ? `Due ${money(x.due)}` : dateText(x.date)}{x.due < x.amount ? `${on ? "" : " ·"} of ${money(x.amount)}` : ""}</small>
                </span>
                {!on && <b className="inv-due">{money(x.due)}</b>}
              </button>
              {on && <input className="input num" inputMode="decimal" aria-label={`Amount against ${x.number}`} value={picks[x.id]} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setPicks({ ...picks, [x.id]: cleanNum(e.target.value) })} />}
            </li>
          );
        })}
      </ul>
      {shown.length < invoices.length && (
        <button type="button" className="link small" onClick={() => setAll(true)}>
          Show all {invoices.length} invoices
        </button>
      )}
      {problem ? (
        <div className="inv-f bad" role="alert">{problem}</div>
      ) : amount > 0 ? (
        <div className="inv-f">
          <span>Against invoices {money(total)}</span>
          {left > 0 ? <b className="warn">{money(left)} on account</b> : <b className="good">All matched</b>}
        </div>
      ) : (
        <div className="inv-f">Tick the invoices this money is for, or type the amount first.</div>
      )}
    </div>
  );
}

/** On a saved receipt: choose or change its invoices. The receipt itself stays as it is. */
export function SettleSheet({ receipt, open, onClose, onSaved }: { receipt: { id: number; number: string; amount: number; partyId: number; against: Against[] }; open: boolean; onClose: () => void; onSaved: (a: Against[]) => void }) {
  const ui = useUi();
  const invoices = useInvoices(open ? receipt.partyId : null, receipt.id);
  const [picks, setPicks] = useState<Picks>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setPicks(picksFrom(receipt.against));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, receipt.id]);
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api<{ against: Against[] }>(`/money/${receipt.id}`, { method: "POST", body: { settle: picksToList(picks) } });
      ui.toast(`Invoices saved on ${receipt.number}`);
      onSaved(r.against);
    } catch (e) {
      ui.toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      title={`${receipt.number} · ${money(receipt.amount)}`}
      onClose={onClose}
      footer={!!invoices?.length && (
        <button type="button" className="btn primary big block" disabled={busy || !!pickProblem(invoices, picks, receipt.amount, money)} onClick={save}>
          {busy ? "Saving…" : "Save invoices"}
        </button>
      )}
    >
      {!invoices ? <Spinner /> : invoices.length ? <InvoicePick invoices={invoices} picks={picks} setPicks={setPicks} amount={receipt.amount} amountTyped /> : <p className="hint">This party has no unpaid invoices.</p>}
    </Sheet>
  );
}
