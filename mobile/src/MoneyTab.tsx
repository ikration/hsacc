import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Me, type Party, type Row, type Saved } from "./api";
import { dateText, money, newKey, parseNum, todayLocal } from "./format";
import { AccountChips } from "./AccountChips";
import { balanceText, PartyPicker } from "./PartyPicker";
import { Empty, NumInput, Spinner, StatusChip, useUi } from "./ui";

type Kind = "RECEIPT" | "PAYMENT";

/** Payment / Receipt tab: receive money from a customer or pay a supplier. */
export function MoneyTab({ me, active }: { me: Me; active: boolean }) {
  const [kind, setKind] = useState<Kind>("RECEIPT");
  return (
    <div className="screen">
      <header className="bar">
        <h1>Payment / Receipt</h1>
      </header>
      <div className="scroll">
        <div className="pad top">
          <div className="seg big" role="tablist">
            <button type="button" role="tab" aria-selected={kind === "RECEIPT"} className={kind === "RECEIPT" ? "on" : ""} onClick={() => setKind("RECEIPT")}>
              Receive payment
            </button>
            <button type="button" role="tab" aria-selected={kind === "PAYMENT"} className={kind === "PAYMENT" ? "on" : ""} onClick={() => setKind("PAYMENT")}>
              Supplier payment
            </button>
          </div>
        </div>
        {/* both stay mounted so switching keeps what was typed */}
        <div hidden={kind !== "RECEIPT"}>
          <MoneyForm kind="RECEIPT" me={me} active={active && kind === "RECEIPT"} />
        </div>
        <div hidden={kind !== "PAYMENT"}>
          <MoneyForm kind="PAYMENT" me={me} active={active && kind === "PAYMENT"} />
        </div>
      </div>
    </div>
  );
}

function MoneyForm({ kind, me, active }: { kind: Kind; me: Me; active: boolean }) {
  const ui = useUi();
  const rec = kind === "RECEIPT";
  const firstAccount = me.accounts.find((a) => a.type === "CASH")?.id ?? me.accounts[0]?.id ?? null;
  const [key, setKey] = useState(newKey);
  const [date, setDate] = useState(todayLocal);
  const [party, setParty] = useState<Party | null>(null);
  const [amount, setAmount] = useState("");
  const [accountId, setAccountId] = useState<number | null>(firstAccount);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = useRef(false); // blocks a second tap before the screen updates
  const [error, setError] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [listErr, setListErr] = useState("");
  const loaded = useRef(false);

  const load = useCallback(async () => {
    setListErr("");
    try {
      setRows((await api<{ rows: Row[] }>(`/money?type=${kind}`)).rows);
    } catch (e) {
      setListErr((e as Error).message);
    }
  }, [kind]);
  useEffect(() => {
    if (!active || loaded.current) return;
    loaded.current = true;
    load();
  }, [active, load]);

  const save = async () => {
    if (busy.current) return;
    const amt = parseNum(amount);
    const problem = !party ? `Choose the ${rec ? "customer" : "supplier"}.` : !(amt > 0) ? "Enter the amount." : !accountId ? "Choose cash or bank." : !date ? "Choose the date." : "";
    if (problem) {
      setError(problem);
      return;
    }
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const s = await api<Saved>("/money", { method: "POST", body: { clientKey: key, type: kind, date, partyId: party!.id, amount: amt, accountId, reference: reference.trim() || null, note: note.trim() || null }, timeoutMs: 45000 });
      ui.toast(`${rec ? "Receipt" : "Payment"} ${s.number} saved · ${money(s.amount)}`);
      setKey(newKey());
      setParty(null);
      setAmount("");
      setReference("");
      setNote("");
      load();
    } catch (e) {
      setError((e as Error).message);
      ui.toast((e as Error).message, "error");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  return (
    <>
      <div className="pad card-form">
        <label className="field">
          <span>Date</span>
          <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <div className="field">
          <span>{rec ? "Customer" : "Supplier"}</span>
          <PartyPicker kind={rec ? "CUSTOMER" : "SUPPLIER"} label={rec ? "Customer" : "Supplier"} value={party} onChange={setParty} />
        </div>
        <label className="field">
          <span>Amount</span>
          <NumInput label="Amount" value={amount} onChange={setAmount} placeholder="0.00" />
        </label>
        {party && parseNum(amount) > 0 && (
          <div className="hint">
            Balance after this: {balanceText(rec ? "CUSTOMER" : "SUPPLIER", rec ? party.balance - parseNum(amount) : party.balance + parseNum(amount))}
          </div>
        )}
        <div className="field">
          <span>Payment method</span>
          <AccountChips accounts={me.accounts} value={accountId} onChange={setAccountId} />
        </div>
        <label className="field">
          <span>Reference number</span>
          <input className="input" placeholder="Optional (UPI / cheque no.)" maxLength={60} value={reference} onChange={(e) => setReference(e.target.value)} />
        </label>
        <label className="field">
          <span>Remarks</span>
          <input className="input" placeholder="Optional" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
        <button type="button" className={"btn big block " + (rec ? "primary" : "pay")} disabled={saving} onClick={save}>
          {saving ? "Saving…" : rec ? "SAVE RECEIPT" : "SAVE PAYMENT"}
        </button>
      </div>
      <div className="section-head pad">
        <h2>Recent {rec ? "receipts" : "payments"}</h2>
      </div>
      {listErr && (
        <div className="pad">
          <div className="error-box">
            {listErr}{" "}
            <button type="button" className="link" onClick={load}>
              Try again
            </button>
          </div>
        </div>
      )}
      {!rows && !listErr && <Spinner />}
      {rows && rows.length === 0 && <Empty title={rec ? "No receipts yet" : "No payments yet"} />}
      <ul className="list">
        {rows?.map((r) => (
          <li key={r.id} className="list-row static">
            <div className="lr-top">
              <b>{r.number}</b>
              <b>{money(r.amount)}</b>
            </div>
            <div className="lr-mid">{r.party}</div>
            <div className="lr-bot">
              <span>
                {dateText(r.date)}
                {r.account ? ` · ${r.account}` : ""}
                {r.note ? ` · ${r.note}` : ""}
              </span>
              {r.status === "Cancelled" && <StatusChip status={r.status} />}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
