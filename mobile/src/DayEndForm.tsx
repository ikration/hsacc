import { useEffect, useRef, useState } from "react";
import { api, type Me, type Saved } from "./api";
import { cleanNum, money, moneyShort, newKey, parseNum, round2, todayLocal } from "./format";
import { Icon } from "./icons";
import { useBack, useUi } from "./ui";

const LAST_GROUP = "hs_dayend_group";
const LAST_BASIS = "hs_dayend_basis";
const LAST_MARGIN = "hs_dayend_margin";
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

/**
 * Day-end retail total: the whole day's counter sales in one entry (amount + margin, qty 1).
 * Group, margin type and the last margin are remembered, so most days it is: amount, Save.
 * `saved` lists day totals already in the list (by date), to warn before entering a day twice.
 */
export function DayEndForm({ me, active, onDone, saved = [] }: { me: Me; active: boolean; onDone: (saved: Saved | null) => void; saved?: { date: string; number: string; amount: number }[] }) {
  const ui = useUi();
  const [key, setKey] = useState(newKey);
  const [date, setDate] = useState(todayLocal);
  const [sales, setSales] = useState("");
  const remembered = Number(read(LAST_GROUP));
  const [groupId, setGroupId] = useState<number | null>(me.groups.some((g) => g.id === remembered) ? remembered : me.groups.length === 1 ? me.groups[0].id : null);
  const [basis, setBasis] = useState<"pct" | "amt">(read(LAST_BASIS) === "amt" ? "amt" : "pct");
  const [m, setM] = useState(() => (read(LAST_BASIS) === "amt" ? "" : read(LAST_MARGIN) ?? ""));
  const marginRef = useRef<HTMLInputElement>(null);
  const banks = me.accounts.filter((a) => a.type !== "CASH");
  const hasCash = me.accounts.some((a) => a.type === "CASH");
  const [bankId, setBankId] = useState<number | null>(banks[0]?.id ?? null);
  const [bankAmt, setBankAmt] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);

  const total = parseNum(sales) || 0;
  const mv = parseNum(m);
  const margin = round2(basis === "amt" ? mv || 0 : (total * (mv || 0)) / 100);
  const inBank = parseNum(bankAmt) || 0;
  const inCash = round2(total - inBank);
  const dirty = !!(sales || bankAmt);

  const cancel = async () => {
    if (dirty && !(await ui.confirm({ title: "Discard the day total?", ok: "Discard", cancel: "Keep editing", danger: true }))) return;
    onDone(null);
  };
  useBack(active, cancel);
  // like the sale form: the bottom bar hides so Save sits at the bottom
  useEffect(() => {
    if (!active) return;
    document.body.classList.add("in-form");
    return () => document.body.classList.remove("in-form");
  }, [active]);

  const save = async () => {
    if (busy.current) return;
    const problem = !(total > 0)
      ? "Type the full day's sales amount."
      : !groupId
        ? "Choose the group."
        : m.trim() === "" || isNaN(mv)
          ? "Type the margin."
          : margin > total
            ? "The margin is more than the day's sales."
            : inCash < 0
              ? "Bank / UPI is more than the day's sales."
              : inCash > 0 && !hasCash
                ? "There is no cash account; put the whole amount in bank / UPI."
                : inBank > 0 && !bankId
                  ? "Choose the bank / UPI account."
                  : "";
    if (problem) {
      setError(problem);
      return;
    }
    const twice = saved.find((x) => x.date === date);
    if (twice && !(await ui.confirm({ title: "Day total already saved", text: `${twice.number} for ${money(twice.amount)} is already saved for this date. Save another one?`, ok: "Save another", cancel: "Go back" }))) return;
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const body = {
        clientKey: key,
        date,
        groupId,
        sales: total,
        ...(basis === "amt" ? { marginAmt: mv } : { marginPct: mv }),
        bank: inBank > 0 && bankId ? [{ accountId: bankId, amount: inBank }] : [],
      };
      const s = await api<Saved>("/day-sales", { method: "POST", body, timeoutMs: 45000 });
      write(LAST_GROUP, String(groupId));
      write(LAST_BASIS, basis);
      write(LAST_MARGIN, m.trim());
      ui.toast(`Day total ${s.number} saved · ${money(s.amount)} · margin ${money(margin)}`);
      setKey(newKey());
      onDone(s);
    } catch (e) {
      const msg = (e as { status?: number }).status === 404 ? "Day-end total needs the latest portal update." : (e as Error).message;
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
        <h1>Day-end retail total</h1>
      </header>
      <div className="scroll pad">
        <label className="amount-box sale">
          <span>Full day's sales</span>
          <span className="amount-in">
            <b>₹</b>
            <input type="text" inputMode="decimal" enterKeyHint={m.trim() && groupId ? "done" : "next"} autoComplete="off" aria-label="Full day's sales" placeholder="0" autoFocus style={{ width: `${Math.min(12, Math.max(1, sales.length)) + 0.7}ch` }} value={sales} onChange={(e) => setSales(cleanNum(e.target.value))} onKeyDown={(e) => e.key === "Enter" && (m.trim() && groupId ? save() : marginRef.current?.focus())} />
          </span>
        </label>
        <div className="form-card">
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
          <div className="field">
            <span>Margin</span>
            <div className="margin-row">
              <input ref={marginRef} className="input num" type="text" inputMode="decimal" enterKeyHint="done" autoComplete="off" aria-label="Margin" onKeyDown={(e) => e.key === "Enter" && save()} placeholder={basis === "pct" ? "e.g. 15" : "e.g. 1800"} value={m} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setM(cleanNum(e.target.value))} />
              <div className="seg" role="radiogroup" aria-label="Margin as">
                <button type="button" role="radio" aria-checked={basis === "pct"} className={basis === "pct" ? "on" : ""} onClick={() => setBasis("pct")}>
                  %
                </button>
                <button type="button" role="radio" aria-checked={basis === "amt"} className={basis === "amt" ? "on" : ""} onClick={() => setBasis("amt")}>
                  ₹
                </button>
              </div>
            </div>
          </div>
          {total > 0 && m.trim() !== "" && (
            <div className="margin-preview">
              <div>
                <small>Margin</small>
                <b>{moneyShort(margin)}</b>
              </div>
              <div>
                <small>Margin %</small>
                <b>{round2((margin / total) * 100)}%</b>
              </div>
              <div>
                <small>Cost</small>
                <b>{moneyShort(round2(total - margin))}</b>
              </div>
            </div>
          )}
          {basis === "pct" && read(LAST_BASIS) !== "amt" && read(LAST_MARGIN) && m === read(LAST_MARGIN) && <div className="hint">Same margin as last time. Change it if today was different.</div>}
        </div>
        <div className="form-card">
          {banks.length > 0 && (
            <>
              <label className="field">
                <span>Received in bank / UPI (optional)</span>
                <input className="input num" type="text" inputMode="decimal" autoComplete="off" placeholder="0" value={bankAmt} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setBankAmt(cleanNum(e.target.value))} />
              </label>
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
          <div className="hint">{total > 0 ? `Cash ${money(Math.max(0, inCash))}${inBank > 0 ? ` · bank / UPI ${money(inBank)}` : ""}` : "The rest is counted as cash."}</div>
          <label className="field">
            <span>Date</span>
            <input className="input" type="date" value={date} max="2099-12-31" onChange={(e) => setDate(e.target.value)} />
          </label>
        </div>
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
      </div>
      <div className="save-bar">
        <button type="button" className="btn primary big block" disabled={saving} onClick={save}>
          {saving ? "Saving…" : `Save day total${total > 0 ? " · " + money(total) : ""}`}
        </button>
      </div>
    </div>
  );
}
