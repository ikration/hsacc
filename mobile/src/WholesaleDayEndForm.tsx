import { useEffect, useRef, useState } from "react";
import { api, type Me, type Saved } from "./api";
import { cleanNum, money, moneyShort, newKey, parseNum, round2, todayLocal } from "./format";
import { Icon } from "./icons";
import { useBack, useUi } from "./ui";

const LAST_GROUP = "hs_wdayend_group";
const LAST_BASIS = "hs_wdayend_basis";
const LAST_MARGIN = "hs_wdayend_margin";
const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* storage off: nothing to remember */
  }
};

type Basis = "pct" | "amt" | "cost";

/**
 * Wholesale day-end total: the whole day's wholesale sales (all parties together) in one entry.
 * Cost / margin is optional (empty = Cost pending, never 100% profit). Money received is optional:
 * normally each party's payment is entered as a receipt, so nothing goes into cash or bank here.
 */
export function WholesaleDayEndForm({ me, active, onDone, saved = [] }: { me: Me; active: boolean; onDone: (saved: Saved | null) => void; saved?: { date: string; number: string; amount: number }[] }) {
  const ui = useUi();
  const [key, setKey] = useState(newKey);
  const [date, setDate] = useState(todayLocal);
  const [sales, setSales] = useState("");
  const remembered = Number(read(LAST_GROUP));
  const [groupId, setGroupId] = useState<number | null>(me.groups.some((g) => g.id === remembered) ? remembered : me.groups.length === 1 ? me.groups[0].id : null);
  // the margin typed last time is filled in again (like the retail day-end), so most days it's amount, Save
  const lastMargin = read(LAST_BASIS) === "pct" || !read(LAST_BASIS) ? read(LAST_MARGIN) ?? "" : "";
  const [costOpen, setCostOpen] = useState(!!lastMargin);
  const [basis, setBasis] = useState<Basis>(read(LAST_BASIS) === "amt" ? "amt" : read(LAST_BASIS) === "cost" ? "cost" : "pct");
  const [m, setM] = useState(lastMargin);
  const [notes, setNotes] = useState("");
  const [payOpen, setPayOpen] = useState(false);
  const hasCash = me.accounts.some((a) => a.type === "CASH");
  const banks = me.accounts.filter((a) => a.type !== "CASH");
  const [cashAmt, setCashAmt] = useState("");
  const [bankId, setBankId] = useState<number | null>(banks[0]?.id ?? null);
  const [bankAmt, setBankAmt] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);

  const total = parseNum(sales) || 0;
  const mv = parseNum(m);
  const typed = m.trim() !== "" && !isNaN(mv);
  const cost = !typed ? null : round2(basis === "cost" ? mv : basis === "amt" ? total - mv : total - (total * mv) / 100);
  const margin = cost === null ? null : round2(total - cost);
  const inCash = parseNum(cashAmt) || 0;
  const inBank = parseNum(bankAmt) || 0;
  const received = round2(inCash + inBank);
  const dirty = !!(sales || (m && m !== lastMargin) || notes || cashAmt || bankAmt);

  const cancel = async () => {
    if (dirty && !(await ui.confirm({ title: "Discard the wholesale day total?", ok: "Discard", cancel: "Keep editing", danger: true }))) return;
    onDone(null);
  };
  useBack(active, cancel);
  useEffect(() => {
    if (!active) return;
    document.body.classList.add("in-form");
    return () => document.body.classList.remove("in-form");
  }, [active]);

  const save = async () => {
    if (busy.current) return;
    const problem = !(total > 0)
      ? "Type the day's wholesale sales amount."
      : !groupId
        ? "Choose the group."
        : cost !== null && cost < 0
          ? "The margin is more than the day's sales."
          : cost !== null && cost > total
            ? "The cost is more than the day's sales."
            : received > total
              ? "Money received is more than the day's sales."
              : inCash > 0 && !hasCash
                ? "There is no cash account."
                : inBank > 0 && !bankId
                  ? "Choose the bank / UPI account."
                  : "";
    if (problem) {
      setError(problem);
      return;
    }
    const twice = saved.find((x) => x.date === date);
    if (twice) {
      setError(`The wholesale day total for this date is already saved (${twice.number}, ${money(twice.amount)}). Edit it in the portal instead of adding a second one.`);
      return;
    }
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const body = {
        clientKey: key,
        channel: "WHOLESALE",
        date,
        groupId,
        sales: total,
        ...(typed ? (basis === "cost" ? { cost: mv } : basis === "amt" ? { marginAmt: mv } : { marginPct: mv }) : {}),
        notes: notes.trim() || null,
        cashAmt: inCash > 0 ? inCash : null,
        bank: inBank > 0 && bankId ? [{ accountId: bankId, amount: inBank }] : [],
      };
      const s = await api<Saved>("/day-sales", { method: "POST", body, timeoutMs: 45000 });
      write(LAST_GROUP, String(groupId));
      write(LAST_BASIS, basis);
      // a margin % is kept for next time; a cost or margin in ₹ is for that day only
      write(LAST_MARGIN, basis === "pct" ? m.trim() : "");
      ui.toast(`Wholesale day total ${s.number} saved · ${money(s.amount)}${margin !== null ? ` · margin ${money(margin)}` : " · cost pending"}`);
      setKey(newKey());
      onDone(s);
    } catch (e) {
      const msg = (e as { status?: number }).status === 404 ? "Wholesale day-end needs the latest portal update." : (e as Error).message;
      setError(msg);
      ui.toast(msg, "error");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="screen form-screen">
      <header className="bar">
        <button type="button" className="icon-btn" aria-label="Back" onClick={cancel}>
          <Icon name="back" size={24} />
        </button>
        <h1>Wholesale day-end total</h1>
      </header>
      <div className="scroll pad">
        <label className="amount-box sale">
          <span>Wholesale sales amount</span>
          <span className="amount-in">
            <b>₹</b>
            <input type="text" inputMode="decimal" enterKeyHint="done" autoComplete="off" aria-label="Wholesale sales amount" placeholder="0" autoFocus style={{ width: `${Math.min(12, Math.max(1, sales.length)) + 0.7}ch` }} value={sales} onChange={(e) => setSales(cleanNum(e.target.value))} onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()} />
          </span>
        </label>
        <div className="form-card">
          <label className="field">
            <span>Date</span>
            <input className="input" type="date" value={date} max="2099-12-31" onChange={(e) => setDate(e.target.value)} />
          </label>
          <div className="field">
            <span>Group</span>
            <div className="chips" role="radiogroup" aria-label="Group">
              {me.groups.map((g) => (
                <button type="button" key={g.id} role="radio" aria-checked={groupId === g.id} className={"chip-btn" + (groupId === g.id ? " on" : "")} onClick={() => setGroupId(g.id)}>
                  {groupId === g.id && <Icon name="check" size={15} stroke={2.6} />} {g.name}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="form-card fold">
          <button type="button" className="fold-head" aria-expanded={costOpen} onClick={() => setCostOpen(!costOpen)}>
            <span className={"fold-chev" + (costOpen ? " open" : "")}><Icon name="chevron" size={16} /></span>
            <span className="grow">Cost / Margin <small>(optional)</small></span>
            <small className={margin === null ? "warn" : "good"}>{total > 0 ? (margin === null ? "Cost pending" : `Margin ${moneyShort(margin)}`) : ""}</small>
          </button>
          {costOpen && (
            <>
              <div className="field">
                <span>{basis === "cost" ? "Total cost" : basis === "amt" ? "Margin amount" : "Margin %"}</span>
                <div className="margin-row">
                  <input className="input num" type="text" inputMode="decimal" enterKeyHint="done" autoComplete="off" aria-label="Cost or margin" placeholder={basis === "pct" ? "e.g. 8" : "e.g. 4000"} value={m} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setM(cleanNum(e.target.value))} />
                  <div className="seg" role="radiogroup" aria-label="Type as">
                    <button type="button" role="radio" aria-checked={basis === "pct"} className={basis === "pct" ? "on" : ""} onClick={() => setBasis("pct")}>%</button>
                    <button type="button" role="radio" aria-checked={basis === "amt"} className={basis === "amt" ? "on" : ""} onClick={() => setBasis("amt")}>₹</button>
                    <button type="button" role="radio" aria-checked={basis === "cost"} className={basis === "cost" ? "on" : ""} onClick={() => setBasis("cost")}>Cost</button>
                  </div>
                </div>
              </div>
              {total > 0 && cost !== null && (
                <div className="margin-preview">
                  <div>
                    <small>Margin</small>
                    <b>{moneyShort(margin!)}</b>
                  </div>
                  <div>
                    <small>Margin %</small>
                    <b>{round2((margin! / total) * 100)}%</b>
                  </div>
                  <div>
                    <small>Cost</small>
                    <b>{moneyShort(cost)}</b>
                  </div>
                </div>
              )}
              <div className="hint">Profit = Sales − Cost. Left empty, the day is saved as Cost pending (not counted as profit). You can add it later in the portal.</div>
            </>
          )}
        </div>

        <div className="form-card">
          <label className="field">
            <span>Notes (optional)</span>
            <input className="input" maxLength={300} placeholder="e.g. 6 parties, mostly Khaad maal" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>

        <div className="form-card fold">
          <button type="button" className="fold-head" aria-expanded={payOpen} onClick={() => setPayOpen(!payOpen)}>
            <span className={"fold-chev" + (payOpen ? " open" : "")}><Icon name="chevron" size={16} /></span>
            <span className="grow">Money received <small>(optional)</small></span>
            <small>{received > 0 ? money(received) : "None"}</small>
          </button>
          {payOpen && (
            <>
              <div className="hint">Only cash or bank received on the spot that is not entered as a receipt from the party.</div>
              <div className="row2">
                {hasCash && (
                  <label className="field">
                    <span>Cash</span>
                    <input className="input num" type="text" inputMode="decimal" autoComplete="off" placeholder="0" value={cashAmt} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setCashAmt(cleanNum(e.target.value))} />
                  </label>
                )}
                {banks.length > 0 && (
                  <label className="field">
                    <span>Bank / UPI</span>
                    <input className="input num" type="text" inputMode="decimal" autoComplete="off" placeholder="0" value={bankAmt} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setBankAmt(cleanNum(e.target.value))} />
                  </label>
                )}
              </div>
              {inBank > 0 && banks.length > 1 && (
                <div className="field">
                  <span>Which account</span>
                  <div className="chips">
                    {banks.map((b) => (
                      <button type="button" key={b.id} className={"chip-btn" + (bankId === b.id ? " on" : "")} onClick={() => setBankId(b.id)}>
                        {b.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
      </div>
      <div className="save-bar">
        <button type="button" className="btn primary big block" disabled={saving} onClick={save}>
          {saving ? "Saving…" : `Save wholesale total${total > 0 ? " · " + money(total) : ""}`}
        </button>
      </div>
    </div>
  );
}
