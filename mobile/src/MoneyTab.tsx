import { useCallback, useEffect, useRef, useState } from "react";
import { MoreButton } from "./nav";
import { api, canEdit, type Me, type Party, type Row, type Saved } from "./api";
import { cleanNum, dateText, initials, money, netWords, newKey, parseNum, timeText, todayLocal, nice, whenText } from "./format";
import { AccountChips } from "./AccountChips";
import { lastAccount, rememberAccount } from "./remember";
import { PartyPicker } from "./PartyPicker";
import { Empty, Fold, Kv, Page, Pager, PullScroll, Section, Spinner, StatusChip, TxRow, usePages, useUi } from "./ui";
import { PdfActions } from "./pdf";
import { WhatsAppButton } from "./share";
import { Icon } from "./icons";
import { InvoicePick, SettleSheet, useInvoices } from "./InvoicePick";
import { pickedTotal, pickProblem, picksToList, type Picks } from "./settle-pick";

type Kind = "RECEIPT" | "PAYMENT";

/** Payment / Receipt tab: receive money from a party or pay a party. */
export function MoneyTab({ me, active, want }: { me: Me; active: boolean; want?: { kind: Kind; n: number; party?: Party } }) {
  const [kind, setKind] = useState<Kind>(want?.kind ?? "PAYMENT");
  // "Receive" / "Pay" on Home, or Receipts in More, pick the side
  const [fill, setFill] = useState<{ kind: Kind; party: Party; n: number } | null>(null);
  const seen = useRef(want?.n ?? 0);
  useEffect(() => {
    if (!want || want.n === seen.current) return;
    seen.current = want.n;
    setKind(want.kind);
    // Receive / Pay on a party's statement: that form opens with the party filled in
    if (want.party) setFill({ kind: want.kind, party: want.party, n: want.n });
  }, [want]);
  // each form registers its list loader, so pulling down refreshes the side that is showing
  const loaders = useRef<Partial<Record<Kind, () => Promise<void>>>>({});
  const register = useCallback((k: Kind, fn: () => Promise<void>) => {
    loaders.current[k] = fn;
  }, []);
  return (
    <div className="screen">
      <header className="bar">
        <h1>{kind === "RECEIPT" ? "Receipts" : "Payments"}</h1>
        <MoreButton />
      </header>
      <PullScroll onRefresh={() => loaders.current[kind]?.()}>
        <div className="pad top">
          <div className="seg big" role="tablist">
            <button type="button" role="tab" aria-selected={kind === "PAYMENT"} className={kind === "PAYMENT" ? "on out" : ""} onClick={() => setKind("PAYMENT")}>
              <Icon name="arrowOut" size={18} stroke={2.2} /> Payment
            </button>
            <button type="button" role="tab" aria-selected={kind === "RECEIPT"} className={kind === "RECEIPT" ? "on in" : ""} onClick={() => setKind("RECEIPT")}>
              <Icon name="arrowIn" size={18} stroke={2.2} /> Receipt
            </button>
          </div>
        </div>
        {/* both stay mounted so switching keeps what was typed */}
        <div hidden={kind !== "RECEIPT"}>
          <MoneyForm kind="RECEIPT" me={me} active={active && kind === "RECEIPT"} register={register} fill={fill?.kind === "RECEIPT" ? fill : null} />
        </div>
        <div hidden={kind !== "PAYMENT"}>
          <MoneyForm kind="PAYMENT" me={me} active={active && kind === "PAYMENT"} register={register} fill={fill?.kind === "PAYMENT" ? fill : null} />
        </div>
      </PullScroll>
    </div>
  );
}

function MoneyForm({ kind, me, active, register, fill }: { kind: Kind; me: Me; active: boolean; register: (k: Kind, fn: () => Promise<void>) => void; fill: { party: Party; n: number } | null }) {
  const ui = useUi();
  const rec = kind === "RECEIPT";
  // cash / bank / UPI used last time for this kind of entry
  const firstAccount = lastAccount(kind, me.accounts);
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
  const [openRow, setOpenRow] = useState<Row | null>(null);
  const [settling, setSettling] = useState(false);
  // receipts: which invoices the money is for. Until an amount is typed, it follows the ticked invoices.
  const [picks, setPicks] = useState<Picks>({});
  const [amountTyped, setAmountTyped] = useState(false);
  const invoices = useInvoices(rec && party ? party.id : null) ?? [];
  const typeAmount = (v: string) => {
    setAmount(v);
    setAmountTyped(v !== "");
  };
  const choose = (p: Picks) => {
    setPicks(p);
    if (!amountTyped) setAmount(pickedTotal(p) ? String(pickedTotal(p)) : "");
  };
  const loaded = useRef(false);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const pg = usePages(rows);
  const loadMore = async () => {
    if (!rows?.length || loadingMore) return;
    setLoadingMore(true);
    try {
      const r = await api<{ rows: Row[]; more?: boolean }>(`/money?type=${kind}&before=${rows[rows.length - 1].id}`);
      setRows([...rows, ...r.rows]);
      setMore(!!r.more);
    } catch (e) {
      ui.toast((e as Error).message, "error");
    } finally {
      setLoadingMore(false);
    }
  };
  const editor = canEdit(me);
  const amountRef = useRef<HTMLInputElement>(null);
  // what the party owes us (receipt) or we owe them (payment): one tap fills it
  const due = party ? (rec ? party.receive ?? Math.max(0, party.balance) : party.pay ?? Math.max(0, -party.balance)) : 0;
  const pickParty = (p: Party | null) => {
    setParty(p);
    setError("");
    if (p?.id !== party?.id) choose({});
    // straight to the amount if it isn't typed yet
    if (p && !amount) setTimeout(() => amountRef.current?.focus(), 250);
  };
  const filled = useRef(0);
  useEffect(() => {
    if (!fill || fill.n === filled.current) return;
    filled.current = fill.n;
    pickParty(fill.party);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fill]);

  const load = useCallback(async () => {
    setListErr("");
    try {
      const r = await api<{ rows: Row[]; more?: boolean }>(`/money?type=${kind}`);
      setRows(r.rows);
      setMore(!!r.more);
    } catch (e) {
      setListErr((e as Error).message);
    }
  }, [kind]);
  useEffect(() => register(kind, load), [register, kind, load]);
  useEffect(() => {
    if (!active || loaded.current) return;
    loaded.current = true;
    load();
  }, [active, load]);

  const save = async () => {
    if (busy.current) return;
    const amt = parseNum(amount);
    const problem = !party ? "Choose the party." : !(amt > 0) ? "Enter the amount." : !accountId ? "Choose cash or bank." : !date ? "Choose the date." : rec ? pickProblem(invoices, picks, amt, money) : "";
    if (problem) {
      setError(problem);
      return;
    }
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const s = await api<Saved>("/money", { method: "POST", body: { clientKey: key, type: kind, date, partyId: party!.id, amount: amt, accountId, reference: reference.trim() || null, note: note.trim() || null, ...(rec ? { settle: picksToList(picks) } : {}) }, timeoutMs: 45000 });
      ui.toast(`${rec ? "Receipt" : "Payment"} ${s.number} saved · ${money(s.amount)}`);
      rememberAccount(kind, accountId);
      setKey(newKey());
      setParty(null);
      setAmount("");
      setAmountTyped(false);
      setPicks({});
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
      {editor && (
      <div className="pad card-form">
        <label className={"amount-box " + (rec ? "in" : "out")}>
          <span>{rec ? "Amount received" : "Amount paid"}</span>
          <span className="amount-in">
            <b>₹</b>
            <input ref={amountRef} type="text" inputMode="decimal" enterKeyHint="done" autoComplete="off" aria-label="Amount" placeholder="0" style={{ width: `${Math.min(12, Math.max(1, amount.length)) + 0.7}ch` }} value={amount} onFocus={(e) => e.currentTarget.select()} onChange={(e) => typeAmount(cleanNum(e.target.value))} />
          </span>
        </label>
        <div className="form-card">
          <div className="field">
            <span>{rec ? "Received from" : "Paid to"}</span>
            <PartyPicker kind={rec ? "CUSTOMER" : "SUPPLIER"} label="Party" value={party} onChange={pickParty} />
          </div>
          {due >= 0.005 && Math.abs((parseNum(amount) || 0) - due) >= 0.005 && (
            <div className="quick">
              <button type="button" className="btn small choice" onClick={() => typeAmount(cleanNum(due.toFixed(2)))}>
                Full due · {money(due)}
              </button>
            </div>
          )}
          {party && parseNum(amount) > 0 && (
            <div className="hint">
              After this: {netWords(rec ? party.balance - parseNum(amount) : party.balance + parseNum(amount))}
            </div>
          )}
          {rec && party && invoices.length > 0 && <InvoicePick key={party.id} invoices={invoices} picks={picks} setPicks={choose} amount={parseNum(amount) || 0} amountTyped={amountTyped} />}
          <div className="field">
            <span>{rec ? "Received in" : "Paid from"}</span>
            <AccountChips accounts={me.accounts} value={accountId} onChange={setAccountId} />
          </div>
          {/* date (today unless changed), reference and purpose: one tap away */}
          <Fold plain id={"money-extra-" + kind} title="Date, reference & purpose" summary={[date === todayLocal() ? "Today" : dateText(date), reference.trim(), note.trim()].filter(Boolean).join(" · ")} open={/date/i.test(error)}>
            <div className="row2">
              <label className="field">
                <span>Date</span>
                <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              </label>
              <label className="field">
                <span>Reference</span>
                <input className="input" placeholder="UPI / cheque" maxLength={60} value={reference} onChange={(e) => setReference(e.target.value)} />
              </label>
            </div>
            <label className="field">
              <span>Purpose (optional)</span>
              <input className="input" placeholder={rec ? "e.g. Old balance" : "e.g. Advance, Khaad bill"} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
          </Fold>
        </div>
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
        <button type="button" className="btn primary big block" disabled={saving} onClick={save}>
          {saving ? "Saving…" : `${rec ? "Save receipt" : "Save payment"}${parseNum(amount) > 0 ? " · " + money(parseNum(amount)) : ""}`}
        </button>
      </div>
      )}
      <div className="section-head pad">
        <h2>Recent {rec ? "receipts" : "payments"}</h2>
      </div>
      <Fold id={"money-pdf-" + kind} title="This month's PDF" tone={rec ? "bg-in" : "bg-out"} icon={<Icon name="reports" />}>
        <div className="pad-in">
          <PdfActions q={{ doc: "money", dir: rec ? "in" : "out", from: todayLocal().slice(0, 8) + "01", to: todayLocal() }} title={`${rec ? "Receipts" : "Payments"} this month`} />
          <div className="hint" style={{ marginTop: 6 }}>PDF of this month&apos;s {rec ? "receipts" : "payments"}. Tap an entry for its voucher PDF.</div>
        </div>
      </Fold>
      <div style={{ height: 10 }} />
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
      <div ref={pg.top} />
      <ul className="list tx-list">
        {pg.rows.map((r) => (
          <li key={r.id}>
            <TxRow
              name={nice(r.party)}
              avatar={<span className="av">{initials(nice(r.party))}</span>}
              meta={
                <>
                  {r.number} · {whenText(r.date, r.at)}
                  {r.account ? ` · ${r.account}` : ""}
                  {r.against?.length ? ` · for ${r.against.map((a) => a.number).join(", ")}` : ""}
                </>
              }
              amount={<span className={rec ? "t-in" : "t-out"}>{money(r.amount)}</span>}
              status={r.status === "Cancelled" ? <StatusChip status={r.status} /> : undefined}
              off={r.status === "Cancelled"}
              onClick={() => setOpenRow(r)}
            />
          </li>
        ))}
      </ul>
      <Pager pg={pg} more={more} loadMore={loadMore} loading={loadingMore} />
      <Page open={!!openRow} title={openRow ? `${rec ? "Receipt" : "Payment"} ${openRow.number}` : ""} onClose={() => setOpenRow(null)} actions={openRow && <WhatsAppButton q={{ doc: "voucher", id: openRow.id }} title={`${rec ? "Receipt" : "Payment"} ${openRow.number}`} />}>
        {openRow && (
          <div className="detail">
            <div className="hero">
              <div className="hero-n">{nice(openRow.party)}</div>
              <div className={"hero-v " + (rec ? "t-in" : "t-out")}>{money(openRow.amount)}</div>
              <div className="hero-s">
                {openRow.status === "Cancelled" ? <StatusChip status={openRow.status} /> : <span>{rec ? "Received" : "Paid"}</span>}
                <span> · {dateText(openRow.date)}</span>
              </div>
            </div>
            <Section title={rec ? "Receipt" : "Payment"}>
              <Kv k="Number">{openRow.number}</Kv>
              <Kv k="Date">{dateText(openRow.date)}</Kv>
              {timeText(openRow.at) && <Kv k="Entered at">{timeText(openRow.at)}</Kv>}
              <Kv k={rec ? "Received from" : "Paid to"}>{nice(openRow.party)}</Kv>
              <Kv k="Amount" strong>{money(openRow.amount)}</Kv>
              {openRow.account && <Kv k={rec ? "Received in" : "Paid from"}>{openRow.account}</Kv>}
            </Section>
            {openRow.against && openRow.status !== "Cancelled" && (
              <Section title="Received against">
                {openRow.against.map((a) => (
                  <Kv key={a.saleId} k={`${a.number} · ${dateText(a.date)}`}>{money(a.amount)}</Kv>
                ))}
                {openRow.amount - pickedOf(openRow) > 0.001 && <Kv k={openRow.against.length ? "On account, no invoice" : "On account, not against an invoice"}>{money(openRow.amount - pickedOf(openRow))}</Kv>}
                {editor && openRow.partyId && (
                  <div className="sec-pad">
                    <button type="button" className="btn ghost block" onClick={() => setSettling(true)}>
                      {openRow.against.length ? "Change invoices" : "Settle against invoices"}
                    </button>
                  </div>
                )}
              </Section>
            )}
            {openRow.note && (
              <Section title="Notes">
                <p className="note-text">{openRow.note}</p>
              </Section>
            )}
            <Section title="PDF">
              <div className="sec-pad">
                <PdfActions q={{ doc: "voucher", id: openRow.id }} title={`${rec ? "Receipt" : "Payment"} ${openRow.number}`} />
              </div>
            </Section>
          </div>
        )}
      </Page>
      {openRow?.partyId && openRow.against && (
        <SettleSheet
          receipt={{ id: openRow.id, number: openRow.number, amount: openRow.amount, partyId: openRow.partyId, against: openRow.against }}
          open={settling}
          onClose={() => setSettling(false)}
          onSaved={(against) => {
            setSettling(false);
            setOpenRow({ ...openRow, against });
            setRows((rs) => rs?.map((r) => (r.id === openRow.id ? { ...r, against } : r)) ?? rs);
          }}
        />
      )}
    </>
  );
}

const pickedOf = (r: Row) => (r.against ?? []).reduce((a, x) => a + x.amount, 0);
