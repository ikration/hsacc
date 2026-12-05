import { useEffect, useMemo, useRef, useState } from "react";
import { api, type Me, type Party, type Saved } from "./api";
import { cleanNum, dateText, money, newKey, parseNum, qtyText, round2, todayLocal } from "./format";
import { ItemSheet, type Line } from "./ItemSheet";
import { PartyPicker } from "./PartyPicker";
import { AccountChips } from "./AccountChips";
import { NumInput, Spinner, useBack, useUi } from "./ui";
import { Icon } from "./icons";
import { lastAccount, rememberAccount } from "./remember";

/** What the portal says can still be returned from a sale or purchase (GET /returns?kind=&of=). */
type Source = {
  id: number;
  number: string;
  date: string;
  channel: "RETAIL" | "WHOLESALE" | null;
  party: Party | null;
  amount: number;
  paid: number;
  items: { productId: number; name: string; unit: string; groupId: number | null; group: string; qty: number; left: number; rate: number; leftAmount: number }[];
  values: { lineId: number; name: string; group: string; sales: number; left: number }[];
};

/** A line on a return made from a sale / purchase: how much of what is left goes back. */
type FromLine = { productId: number; name: string; unit: string; group: string; left: number; rate: number; leftAmount: number; q: string };
/** quantity typed on a line (blank or bad = 0) */
const qOf = (l: FromLine) => Math.max(0, parseNum(l.q) || 0);
type FromValue = { lineId: number; name: string; group: string; left: number; amount: string };

/**
 * Sales return or purchase return. From a sale / purchase (`of`): the party, sale type, items and
 * prices come from it with every item set to its full quantity, so a full return is one tap on Save;
 * − / + change the quantity. Without one: party and items as on a new sale / purchase.
 * Refund: "Full refund" in cash / bank (the method used last time), or "Adjust in account".
 */
export function ReturnForm({ mode, me, active, of, onDone }: { mode: "sale" | "purchase"; me: Me; active: boolean; of: number | null; onDone: (saved: Saved | null) => void }) {
  const ui = useUi();
  const sale = mode === "sale";
  const payFor = sale ? "sale" : "purchase";
  const [clientKey] = useState(newKey);
  const [src, setSrc] = useState<Source | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [date, setDate] = useState(todayLocal);
  const [channel, setChannel] = useState<"RETAIL" | "WHOLESALE">("RETAIL");
  const [party, setParty] = useState<Party | null>(null);
  const [fromLines, setFromLines] = useState<FromLine[]>([]);
  const [fromValues, setFromValues] = useState<FromValue[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [sheet, setSheet] = useState<{ edit: Line | null } | null>(() => (of ? null : { edit: null }));
  // full: everything refunded now; none: taken off the party's account; part: the typed amount
  const [refundMode, setRefundMode] = useState<"full" | "none" | "part">("full");
  const [refund, setRefund] = useState("");
  const [accountId, setAccountId] = useState<number | null>(() => lastAccount(payFor, me.accounts));
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);

  const loadSource = async () => {
    if (!of) return;
    setLoadErr("");
    try {
      const s = await api<Source>(`/returns?kind=${mode}&of=${of}`);
      setSrc(s);
      setParty(s.party);
      setChannel(s.channel === "WHOLESALE" ? "WHOLESALE" : "RETAIL");
      // everything still left, so a full return needs no change
      setFromLines(s.items.filter((i) => i.left > 0).map((i) => ({ productId: i.productId, name: i.name, unit: i.unit, group: i.group, left: i.left, rate: i.rate, leftAmount: i.leftAmount, q: qtyText(i.left) })));
      setFromValues(s.values.filter((v) => v.left > 0).map((v) => ({ lineId: v.lineId, name: v.name, group: v.group, left: v.left, amount: cleanNum(v.left.toFixed(2)) })));
      // a sale / purchase left on account is returned on account; a paid one is refunded
      setRefundMode(s.party && s.paid < 0.005 ? "none" : "full");
    } catch (e) {
      setLoadErr((e as Error).message);
    }
  };
  useEffect(() => {
    loadSource();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [of]);

  // a linked line's amount: the price charged; all of what is left takes the exact amount left
  const fromAmt = (l: FromLine) => (qOf(l) >= l.left ? l.leftAmount : round2(qOf(l) * l.rate));
  const total = useMemo(
    () => round2(fromLines.reduce((a, l) => a + (qOf(l) > 0 ? fromAmt(l) : 0), 0) + fromValues.reduce((a, v) => a + (parseNum(v.amount) || 0), 0) + lines.reduce((a, l) => a + round2(l.qty * l.rate), 0)),
    [fromLines, fromValues, lines],
  );
  const refundN = refundMode === "full" ? total : refundMode === "none" ? 0 : parseNum(refund) || 0;
  const onAccount = round2(total - refundN);
  const count = fromLines.filter((l) => qOf(l) > 0).length + fromValues.filter((v) => (parseNum(v.amount) || 0) > 0).length + lines.length;

  const dirty = count > 0 && (!of || fromLines.some((l) => qOf(l) !== l.left) || !!note.trim());
  const cancel = async () => {
    if (saving) return;
    if (!of && dirty && !(await ui.confirm({ title: "Discard this return?", text: `${count} item${count === 1 ? "" : "s"} entered will be lost.`, ok: "Discard", cancel: "Keep editing", danger: true }))) return;
    onDone(null);
  };
  useBack(active && !sheet, cancel);
  useEffect(() => {
    if (!active) return;
    document.body.classList.add("in-form");
    return () => document.body.classList.remove("in-form");
  }, [active]);

  const step = (l: FromLine, by: number) => {
    setError("");
    // whole units up and down; a part quantity (e.g. 2.5 kg) steps to the next whole number
    const q = qOf(l);
    const next = by > 0 ? Math.min(l.left, Math.floor(q + 1e-9) + 1) : Math.max(0, Math.ceil(q - 1e-9) - 1);
    setFromLines((ls) => ls.map((x) => (x.productId === l.productId ? { ...x, q: qtyText(next) } : x)));
  };
  const setAll = (full: boolean) => {
    setError("");
    setFromLines((ls) => ls.map((x) => ({ ...x, q: full ? qtyText(x.left) : "0" })));
    setFromValues((vs) => vs.map((v) => ({ ...v, amount: full ? cleanNum(v.left.toFixed(2)) : "" })));
  };

  const save = async () => {
    if (busy.current) return;
    let problem = "";
    if (!date) problem = "Choose the date.";
    else if (of && src && date < src.date) problem = `The return date can't be before ${src.number}'s date.`;
    else if (fromLines.some((l) => qOf(l) > l.left + 1e-9)) problem = `Only ${(() => { const l = fromLines.find((x) => qOf(x) > x.left + 1e-9)!; return `${qtyText(l.left)} ${l.unit} of ${l.name}`; })()} is left to return.`;
    else if (count === 0 || total <= 0) problem = of ? "Set the quantity of at least one item to return." : "Add at least one item.";
    else if (fromValues.some((v) => (parseNum(v.amount) || 0) > v.left + 0.001)) problem = "An amount is more than is left to return on that line.";
    else if (refundN > total + 0.001) problem = "The refund can't be more than the return total.";
    else if (refundN > 0 && !accountId) problem = "Choose the payment method.";
    else if (onAccount > 0.001 && !party) problem = `${money(onAccount)} is not refunded. Choose the party to take it off their account, or refund it in full.`;
    if (problem) {
      setError(problem);
      return;
    }
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const body = {
        clientKey,
        kind: sale ? "SALE" : "PURCHASE",
        returnOfId: of,
        date,
        channel: sale ? channel : undefined,
        partyId: party?.id ?? null,
        note: note.trim() || null,
        lines: of ? fromLines.filter((l) => qOf(l) > 0).map((l) => ({ productId: l.productId, qty: qOf(l), rate: l.rate })) : lines.map((l) => ({ productId: l.productId, qty: l.qty, rate: l.rate })),
        valueLines: fromValues.filter((v) => (parseNum(v.amount) || 0) > 0).map((v) => ({ lineId: v.lineId, amount: parseNum(v.amount) })),
        refund: round2(refundN),
        accountId: refundN > 0 ? accountId : null,
      };
      const saved = await api<Saved>("/returns", { method: "POST", body, timeoutMs: 45000 });
      if (refundN > 0) rememberAccount(payFor, accountId);
      onDone(saved);
    } catch (e) {
      // the same entry key goes again on retry, so a save that reached the server is never made twice
      setError((e as Error).message);
      ui.toast((e as Error).message, "error");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  const title = sale ? "Sales return" : "Purchase return";
  return (
    <div className="screen form-screen">
      <header className="bar">
        <button type="button" className="icon-btn" aria-label="Back" onClick={cancel}>
          <Icon name="back" size={24} />
        </button>
        <h1>{src ? `${title} · ${src.number}` : title}</h1>
      </header>
      <div className="scroll pad">
        {of && !src && !loadErr && <Spinner />}
        {loadErr && (
          <div className="error-box">
            {loadErr}{" "}
            <button type="button" className="link" onClick={loadSource}>
              Try again
            </button>
          </div>
        )}
        {(!of || src) && (
          <>
            <div className="form-card">
              {src && (
                <div className="ret-from">
                  <Icon name="ret" size={18} stroke={2.2} />
                  <span>
                    Returning goods from {sale ? "invoice" : "purchase"} <b>{src.number}</b> of {dateText(src.date)}
                    {src.channel ? ` · ${src.channel === "WHOLESALE" ? "Wholesale" : "Retail"}` : ""}
                  </span>
                </div>
              )}
              <div className="row2">
                <label className="field">
                  <span>Return date</span>
                  <input className="input" type="date" value={date} min={src?.date} max="2099-12-31" onChange={(e) => (setError(""), setDate(e.target.value))} />
                </label>
                {sale && !src && (
                  <div className="field">
                    <span>Sale type</span>
                    <div className="seg">
                      {(["RETAIL", "WHOLESALE"] as const).map((c) => (
                        <button type="button" key={c} className={channel === c ? "on" : ""} onClick={() => setChannel(c)}>
                          {c === "RETAIL" ? "Retail" : "Wholesale"}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              <div className="field">
                <span>Party</span>
                {src ? (
                  <div className="picker-val static">
                    <b>{src.party?.name ?? (sale ? "Walk-in customer" : "No party")}</b>
                  </div>
                ) : (
                  <PartyPicker
                    kind={sale ? "CUSTOMER" : "SUPPLIER"}
                    label="Party"
                    value={party}
                    onChange={(p) => {
                      setError("");
                      setParty(p);
                      // with a party the return usually comes off their account; without one it is refunded
                      setRefundMode(p ? "none" : "full");
                    }}
                    none={sale ? { label: "Walk-in customer", hint: "Refunded in full." } : { label: "No party", hint: "Refunded in full." }}
                  />
                )}
              </div>
            </div>

            <div className="section-head">
              <h2>Items returned {count > 0 && <span className="count">{count}</span>}</h2>
              {src && (fromLines.length + fromValues.length > 1) && (
                <button type="button" className="link" onClick={() => setAll(count === 0)}>
                  {count === 0 ? "Return all" : "Clear all"}
                </button>
              )}
            </div>
            {src && fromLines.length + fromValues.length === 0 && <div className="empty small">Everything on {src.number} has already been returned.</div>}
            {src && fromLines.length > 0 && (
              <ul className="lines">
                {fromLines.map((l) => (
                  <li key={l.productId} className={"line ret-line" + (qOf(l) > 0 ? "" : " off")}>
                    <div className="line-main">
                      <b>{l.name}</b>
                      <small>
                        {l.group} · {money(l.rate)} each · {qtyText(l.left)} {l.unit} left
                      </small>
                    </div>
                    <div className="stepper">
                      <button type="button" aria-label={`One less ${l.name}`} disabled={qOf(l) <= 0} onClick={() => step(l, -1)}>
                        −
                      </button>
                      <input className="q" type="text" inputMode="decimal" enterKeyHint="done" autoComplete="off" aria-label={`Quantity of ${l.name} returned`} value={l.q} onFocus={(e) => e.target.select()} onChange={(e) => (setError(""), setFromLines((ls) => ls.map((x) => (x.productId === l.productId ? { ...x, q: e.target.value.replace(/[^\d.]/g, "") } : x))))} />
                      <button type="button" aria-label={`One more ${l.name}`} disabled={qOf(l) >= l.left} onClick={() => step(l, 1)}>
                        +
                      </button>
                    </div>
                    <div className="line-amt">{money(qOf(l) > 0 ? fromAmt(l) : 0)}</div>
                  </li>
                ))}
              </ul>
            )}
            {src && fromValues.length > 0 && (
              <ul className="lines">
                {fromValues.map((v) => (
                  <li key={v.lineId} className="line ret-line">
                    <div className="line-main">
                      <b>{v.name}</b>
                      <small>
                        {v.group} · {money(v.left)} left
                      </small>
                    </div>
                    <span className="sum-input">
                      <NumInput label={`Amount returned on ${v.name}`} value={v.amount} done onChange={(x) => (setError(""), setFromValues((vs) => vs.map((y) => (y.lineId === v.lineId ? { ...y, amount: x } : y))))} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {!src && (
              <>
                {lines.length === 0 && <div className="empty small">No items yet. Tap “Add item” below.</div>}
                <ul className="lines">
                  {lines.map((l) => (
                    <li key={l.key} className="line">
                      <button type="button" className="line-main" onClick={() => setSheet({ edit: l })} aria-label={`Edit ${l.name}`}>
                        <b>{l.name}</b>
                        <small>
                          {l.group} · {qtyText(l.qty)} {l.unit} × {money(l.rate)}
                        </small>
                      </button>
                      <div className="line-amt">{money(round2(l.qty * l.rate))}</div>
                      <button type="button" className="icon-btn del" aria-label={`Remove ${l.name}`} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>
                        <Icon name="trash" size={19} />
                      </button>
                    </li>
                  ))}
                </ul>
                <button type="button" className="btn add big block" onClick={() => setSheet({ edit: null })}>
                  <Icon name="plus" size={22} stroke={2.2} /> Add item
                </button>
              </>
            )}

            <div className="summary">
              <div className="grand">
                <span>Return total</span>
                <b>{money(total)}</b>
              </div>
              <div className="quick" role="radiogroup" aria-label="Refund">
                <button type="button" role="radio" aria-checked={refundMode === "full"} className={"btn small choice" + (refundMode === "full" ? " on" : "")} onClick={() => (setError(""), setRefundMode("full"), setRefund(""))}>
                  {refundMode === "full" && <Icon name="check" size={16} stroke={2.6} />} Full refund
                </button>
                {party && (
                  <button type="button" role="radio" aria-checked={refundMode === "none"} className={"btn small choice" + (refundMode === "none" ? " on" : "")} onClick={() => (setError(""), setRefundMode("none"), setRefund(""))}>
                    {refundMode === "none" && <Icon name="check" size={16} stroke={2.6} />} Adjust in account
                  </button>
                )}
                {refundMode === "part" && <span className="part-tag">Part refund</span>}
              </div>
              <div>
                <span>{sale ? "Refund paid now" : "Refund received now"}</span>
                <span className="sum-input">
                  <NumInput label={sale ? "Refund paid now" : "Refund received now"} value={refundMode === "full" ? (total > 0 ? cleanNum(total.toFixed(2)) : "") : refundMode === "none" ? "" : refund} onChange={(v) => (setError(""), setRefund(v), setRefundMode("part"))} />
                </span>
              </div>
              {refundN > 0 && (
                <div className="field">
                  <span>{sale ? "Refund paid from" : "Refund received in"}</span>
                  <AccountChips accounts={me.accounts} value={accountId} onChange={(id) => (setError(""), setAccountId(id))} />
                </div>
              )}
              {party && (
                <div className={"grand " + (onAccount > 0.001 ? "good" : "")}>
                  <span>{sale ? "Taken off Receivable (In)" : "Taken off Payable (Out)"}</span>
                  <b>{money(Math.max(0, onAccount))}</b>
                </div>
              )}
            </div>
            <div className="form-card" style={{ marginTop: 16 }}>
              <label className="field">
                <span>Reason / remarks (optional)</span>
                <input className="input" placeholder="e.g. damaged, wrong size" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
            </div>
            {error && (
              <div className="error-box" role="alert">
                {error}
              </div>
            )}
          </>
        )}
      </div>
      <div className="save-bar">
        <button type="button" className="btn primary big block" disabled={saving || (!!of && !src)} onClick={save}>
          {saving ? "Saving…" : `Save return · ${money(total)}`}
        </button>
      </div>
      {!of && (
        <ItemSheet
          open={!!sheet}
          mode={mode}
          groups={me.groups}
          edit={sheet?.edit ?? null}
          onClose={() => setSheet(null)}
          onSave={(l, more) => {
            setError("");
            // a sales return carries no cost & margin: the goods come back at the average cost
            const line = { ...l, ci: undefined };
            setLines((ls) => (sheet?.edit ? ls.map((x) => (x.key === l.key ? line : x)) : [...ls, line]));
            if (!more) setSheet(null);
          }}
        />
      )}
    </div>
  );
}
