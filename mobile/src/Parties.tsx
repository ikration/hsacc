import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type LedgerKind, type Party, type Statement } from "./api";
import { dateText, drCr, money, netWords, receivePayText, todayLocal, nice } from "./format";
import { PERIODS, PERIOD_LABELS, periodRange, periodText, type PeriodPreset } from "./period";
import { phoneMatches } from "./phone";
import { Icon } from "./icons";
import { Empty, Fold, Pager, PullScroll, Spinner, useBack, usePages, useUi } from "./ui";
import { PdfActions } from "./pdf";
import { WhatsAppButton } from "./share";
import { PAY_TONE, PayRecordView } from "./PayRecord";

const round = (n: number) => Math.round(n * 100) / 100;
const tone = (b: number) => (Math.abs(b) < 0.005 ? "" : b > 0 ? "t-in" : "t-out");
const ROLE = { CUSTOMER: "Customer", SUPPLIER: "Supplier", BOTH: "Customer & supplier" } as const;
const SHOW = [
  ["", "All"],
  ["CUSTOMER", "Customers"],
  ["SUPPLIER", "Suppliers"],
  ["BOTH", "Both"],
  ["receivable", "Receivable (In)"],
  ["payable", "Payable (Out)"],
] as const;
type Show = (typeof SHOW)[number][0];
const rec = (p: Party) => p.receive ?? Math.max(0, p.balance);
const pay = (p: Party) => p.pay ?? Math.max(0, -p.balance);

/** Parties: customers and suppliers in one list, with To receive and To pay; tap one for its statement. */
/** onMoney: Receive / Pay buttons on a statement open that entry with the party filled in (editors only). */
export type OnMoney = (kind: "RECEIPT" | "PAYMENT", party: Party) => void;
export function PartyList({ active, onClose, show: initialShow = "", onMoney }: { active: boolean; onClose: () => void; show?: "receivable" | "payable" | ""; onMoney?: OnMoney }) {
  const [rows, setRows] = useState<Party[] | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [show, setShow] = useState<Show>(initialShow);
  const [open, setOpen] = useState<Party | null>(null);
  const seq = useRef(0);
  const [record, setRecord] = useState(false);
  useBack(active && !open && !record, onClose);

  const load = useCallback(async () => {
    const n = ++seq.current;
    setErr("");
    try {
      const r = await api<{ parties: Party[] }>(`/parties?limit=500`);
      if (n === seq.current) setRows(r.parties);
    } catch (e) {
      if (n === seq.current) setErr((e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (rows ?? []).filter((p) => {
      if (show === "CUSTOMER" && p.type === "SUPPLIER") return false;
      if (show === "SUPPLIER" && p.type === "CUSTOMER") return false;
      if (show === "BOTH" && p.type !== "BOTH") return false;
      if (show === "receivable" && rec(p) < 0.005) return false;
      if (show === "payable" && pay(p) < 0.005) return false;
      const hay = [p.name, p.town, p.phone].filter(Boolean).join(" ").toLowerCase();
      return words.every((w) => hay.includes(w) || phoneMatches(p.phone, w));
    });
  }, [rows, q, show]);
  const toReceive = (rows ?? []).reduce((a, p) => a + rec(p), 0);
  const toPay = (rows ?? []).reduce((a, p) => a + pay(p), 0);
  const pg = usePages(shown, `${q}|${show}`);

  return (
    <div className="layer">
      <div className="screen">
        <header className="bar">
          <button type="button" className="icon-btn" aria-label="Back" onClick={onClose}>
            <Icon name="back" size={24} />
          </button>
          <h1>Parties</h1>
          <WhatsAppButton q={{ doc: "parties", status: "active", show: show || undefined, q: q.trim() || undefined }} title="Party balances" />
          <button type="button" className="icon-btn" aria-label="Refresh" onClick={load}>
            <Icon name="refresh" size={21} />
          </button>
        </header>
        <PullScroll onRefresh={load}>
          {rows && (
            <div className="panel figs" style={{ marginTop: 14 }}>
              <div>
                <div className="fig-l">Receivable (In)</div>
                <div className="fig-v t-in">{money(toReceive)}</div>
              </div>
              <div>
                <div className="fig-l">Payable (Out)</div>
                <div className="fig-v t-out">{money(toPay)}</div>
              </div>
              <div className="wide">
                <div className="fig-l">Net position</div>
                <div className={"fig-v " + tone(toReceive - toPay)}>{netWords(toReceive - toPay)}</div>
              </div>
            </div>
          )}
          <ul className="menu" style={{ marginTop: 10 }}>
            <li>
              <button type="button" onClick={() => setRecord(true)}>
                <Icon name="history" />
                <span className="grow">Who pays on time</span>
                <small className="menu-sub">Payment record of credit parties</small>
                <Icon name="chevron" size={16} />
              </button>
            </li>
          </ul>
          <div className="pad top">
            <input className="input search" type="search" placeholder="Search party name, mobile or town" value={q} onChange={(e) => setQ(e.target.value)} enterKeyHint="search" />
            <div className="chips scroll-x">
              {SHOW.map(([k, l]) => (
                <button key={k} type="button" className={"chip-btn" + (show === k ? " on" : "")} onClick={() => setShow(k)}>
                  {l}
                </button>
              ))}
            </div>
          </div>
          {err && (
            <div className="pad" style={{ marginTop: 12 }}>
              <div className="error-box">
                {err}{" "}
                <button type="button" className="link" onClick={load}>
                  Try again
                </button>
              </div>
            </div>
          )}
          {!rows && !err && <Spinner />}
          {rows && shown.length === 0 && <Empty title="No party found" text={q ? "Check the spelling." : "Parties are added from a sale, purchase, receipt, payment or the portal."} />}
          <div ref={pg.top} />
          <ul className="list" style={{ marginTop: 12 }}>
            {pg.rows.map((p) => (
              <li key={p.id}>
                <button type="button" className="list-row" onClick={() => setOpen(p)}>
                  <div className="lr-top">
                    <b>{nice(p.name)}</b>
                    <b className={tone(p.balance)}>{Math.abs(p.balance) < 0.005 ? "" : money(Math.abs(p.balance))}</b>
                  </div>
                  <div className="lr-bot">
                    <span>{[p.type && ROLE[p.type], p.phone].filter(Boolean).join(" · ") || " "}</span>
                    <span>{Math.abs(p.balance) < 0.005 ? "Settled" : p.balance > 0 ? "net receivable" : "net payable"}</span>
                  </div>
                  {rec(p) >= 0.005 && pay(p) >= 0.005 && <div className="lr-bot"><span>{receivePayText(p)}</span></div>}
                </button>
              </li>
            ))}
          </ul>
          <Pager pg={pg} />
        </PullScroll>
      </div>
      {open && <StatementView party={open} active={active} onClose={() => setOpen(null)} onMoney={onMoney} />}
      {record && <PayRecordView active={active} onClose={() => setRecord(false)} onMoney={onMoney} />}
    </div>
  );
}

const KINDS: [LedgerKind | "", string][] = [
  ["", "All"],
  ["SALE", "Sales"],
  ["PURCHASE", "Purchases"],
  ["RECEIPT", "Receipts"],
  ["PAYMENT", "Payments"],
];
const KIND_LABEL: Record<LedgerKind, string> = { SALE: "Sale", PURCHASE: "Purchase", RECEIPT: "Receipt", PAYMENT: "Payment" };

/** One party's combined statement for a period (This month by default): opening balance brought forward,
 *  the period's entries with Out (Dr) / In (Cr), and the closing balance; PDF of the same period. */
export function StatementView({ party, active, onClose, onMoney }: { party: Party; active: boolean; onClose: () => void; onMoney?: OnMoney }) {
  const ui = useUi();
  const [s, setS] = useState<Statement | null>(null);
  const [err, setErr] = useState("");
  const [kind, setKind] = useState<LedgerKind | "">("");
  const [preset, setPreset] = useState<PeriodPreset>("month");
  // typed dates for Custom period, and the dates actually applied
  const [cFrom, setCFrom] = useState("");
  const [cTo, setCTo] = useState("");
  const [range, setRange] = useState<{ from?: string; to?: string }>(() => periodRange("month", todayLocal()));
  const [loading, setLoading] = useState(false);
  useBack(active, onClose);

  const query = useMemo(() => {
    const q = new URLSearchParams();
    if (kind) q.set("kind", kind);
    if (range.from) q.set("from", range.from);
    if (range.to) q.set("to", range.to);
    const t = q.toString();
    return t ? "?" + t : "";
  }, [kind, range]);

  const seq = useRef(0);
  const load = useCallback(async () => {
    const n = ++seq.current;
    setErr("");
    setLoading(true);
    try {
      const r = await api<Statement>(`/statement/${party.id}${query}`);
      if (n === seq.current) setS(r);
    } catch (e) {
      if (n === seq.current) setErr((e as { status?: number }).status === 404 && !(e as Error).message.includes("party") ? "Statements need the latest portal update." : (e as Error).message);
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [party.id, query]);
  // also when coming back to it, so a receipt or payment just saved shows
  useEffect(() => {
    if (active) load();
  }, [load, active]);

  const pick = (p: PeriodPreset) => {
    setPreset(p);
    if (p === "custom") {
      // start the custom dates from what is shown now
      setCFrom((f) => f || range.from || "");
      setCTo((t) => t || range.to || todayLocal());
      return;
    }
    setRange(periodRange(p, todayLocal()));
  };
  const applyCustom = () => {
    if (!cFrom && !cTo) {
      ui.toast("Choose a From date or a To date.", "error");
      return;
    }
    const r = periodRange("custom", todayLocal(), { from: cFrom, to: cTo });
    setCFrom(r.from ?? "");
    setCTo(r.to ?? "");
    setRange(r);
  };

  const receive = s?.receive ?? Math.max(0, s?.closing ?? 0);
  const payV = s?.pay ?? Math.max(0, -(s?.closing ?? 0));
  const opening = s ? s.broughtForward ?? s.opening : 0;
  const closingP = s ? s.endBalance ?? s.closing : 0;
  const ptext = periodText(range.from, range.to);
  const pg = usePages(s?.rows, query);
  const firstPage = pg.page === 0;
  const lastPage = pg.page >= pg.pages - 1;
  const money4 = (k: "RECEIPT" | "PAYMENT") => onMoney?.(k, { ...party, receive, pay: payV, balance: round(receive - payV) });
  return (
    <div className="layer">
      <div className="screen">
        <header className="bar">
          <button type="button" className="icon-btn" aria-label="Back" onClick={onClose}>
            <Icon name="back" size={24} />
          </button>
          <h1 className="ellipsis">{nice(party.name)}</h1>
          <WhatsAppButton q={{ doc: "statement", party: party.id, kind: kind || undefined, from: range.from, to: range.to }} title={`Statement: ${party.name} (${ptext})`} />
        </header>
        <PullScroll onRefresh={load}>
          {err && (
            <div className="pad" style={{ marginTop: 14 }}>
              <div className="error-box">
                {err}{" "}
                <button type="button" className="link" onClick={load}>
                  Try again
                </button>
              </div>
            </div>
          )}
          {!s && !err && <Spinner />}
          {s && (
            <>
              <div className="cap">Balance now (all dates)</div>
              <div className="panel figs">
                <div>
                  <div className="fig-l">Receivable (In)</div>
                  <div className="fig-v big t-in">{money(receive)}</div>
                </div>
                <div>
                  <div className="fig-l">Payable (Out)</div>
                  <div className="fig-v big t-out">{money(payV)}</div>
                </div>
                <div className="wide">
                  <div className={"fig-v " + tone(s.closing)}>{netWords(s.closing)}</div>
                  <div className="fig-s">{[s.party.type && ROLE[s.party.type], s.party.contactPerson, s.party.phone, s.party.town].filter(Boolean).join(" · ")}</div>
                </div>
                {s.record && (
                  <div className="wide">
                    <div className="fig-l">Credit payment history</div>
                    <div>
                      <span className={"chip " + PAY_TONE[s.record.rating]}>{s.record.label}</span>
                    </div>
                    <div className="fig-s">{s.record.text}</div>
                    {s.record.overdue > 0 && (
                      <div className="fig-s t-out">
                        Overdue {money(s.record.overdue)}, oldest {s.record.overdueDays} days
                      </div>
                    )}
                  </div>
                )}
              </div>
              {onMoney && (
                <div className="pad dayend-pair" style={{ marginTop: 10 }}>
                  <button type="button" className="btn ghost big block tone-in" onClick={() => money4("RECEIPT")}>
                    <Icon name="arrowIn" size={20} /> Receive money
                  </button>
                  <button type="button" className="btn ghost big block tone-out" onClick={() => money4("PAYMENT")}>
                    <Icon name="arrowOut" size={20} /> Pay money
                  </button>
                </div>
              )}

              {/* the period is chosen in a fold: its header shows the period in use */}
              <Fold title="Statement period" tone="bg-brand" icon={<Icon name="calendar" />} summary={PERIOD_LABELS[preset]}>
                <div className="pad-in period">
                  <div className="chips" role="group" aria-label="Period">
                    {PERIODS.map((p) => (
                      <button key={p} type="button" className={"chip-btn" + (preset === p ? " on" : "")} aria-pressed={preset === p} onClick={() => pick(p)}>
                        {PERIOD_LABELS[p]}
                      </button>
                    ))}
                  </div>
                  {preset === "custom" && (
                    <div className="form-card" style={{ marginBottom: 0 }}>
                      <div className="period-dates">
                        <label className="field">
                          <span>From date</span>
                          <input className="input" type="date" value={cFrom} max={cTo || undefined} onChange={(e) => setCFrom(e.target.value)} />
                        </label>
                        <label className="field">
                          <span>To date</span>
                          <input className="input" type="date" value={cTo} min={cFrom || undefined} onChange={(e) => setCTo(e.target.value)} />
                        </label>
                      </div>
                      <button type="button" className="btn primary block" style={{ margin: "12px 0" }} onClick={applyCustom}>
                        Apply filter
                      </button>
                    </div>
                  )}
                </div>
              </Fold>
              <div className="period-note" aria-live="polite" style={{ margin: "8px 16px 0" }}>
                Period: {ptext}
                {loading ? " · loading…" : ""}
              </div>

              <div className="panel figs" style={{ marginTop: 10 }}>
                <div>
                  <div className="fig-l">Opening balance{range.from ? " (b/f)" : ""}</div>
                  <div className={"fig-v " + tone(opening)}>{drCr(opening)}</div>
                </div>
                <div>
                  <div className="fig-l">Closing balance</div>
                  <div className={"fig-v " + tone(closingP)}>{drCr(closingP)}</div>
                </div>
                <div>
                  <div className="fig-l">Out (Dr) in period</div>
                  <div className="fig-v t-out">{money(s.totalOut)}</div>
                </div>
                <div>
                  <div className="fig-l">In (Cr) in period</div>
                  <div className="fig-v t-in">{money(s.totalIn)}</div>
                </div>
              </div>

              <div className="pad" style={{ marginTop: 10 }}>
                <PdfActions q={{ doc: "statement", party: party.id, kind: kind || undefined, from: range.from, to: range.to }} title={`Statement: ${party.name} (${ptext})`} />
              </div>
              <div className="pad top">
                <div className="chips scroll-x" role="group" aria-label="Type">
                  {KINDS.map(([k, l]) => (
                    <button key={k} type="button" className={"chip-btn" + (kind === k ? " on" : "")} aria-pressed={kind === k} onClick={() => setKind(k)}>
                      {l}
                    </button>
                  ))}
                </div>
              </div>
              <Fold id="party-drcr-key" title="What Out · Dr and In · Cr mean" tone="bg-brand" icon={<Icon name="note" />}>
                <div className="legend pad-in">
                  <span>
                    <b className="t-out">Out · Dr</b> goods sold to them or money paid to them
                  </span>
                  <span>
                    <b className="t-in">In · Cr</b> money received from them or goods bought from them
                  </span>
                  <span>Balance Dr = Receivable (In) · Cr = Payable (Out)</span>
                </div>
              </Fold>
              <div className="cap">
                <span>Entries</span>
                <span>Newest first</span>
              </div>
              <div ref={pg.top} />
              <ul className="list stmt">
                {firstPage && <li className="list-row static bal">
                  <div className="lr-top">
                    <span className="lr-mid">
                      <b>Closing balance</b>
                      <span className="stmt-row-sub">{range.to ? `on ${dateText(range.to)}` : "now"}</span>
                    </span>
                    <b className={tone(closingP)}>{drCr(closingP)}</b>
                  </div>
                </li>}
                {s.rows.length === 0 && (
                  <li className="list-row static">
                    <div className="empty small" style={{ border: 0 }}>
                      {kind ? "No entries of this type in this period." : "No transactions in this period."}
                    </div>
                  </li>
                )}
                {pg.rows.map((r, i) => (
                  <li key={pg.page * 10 + i} className={"list-row static" + (r.cancelled ? " off" : "")}>
                    <div className="lr-top">
                      <span className="lr-mid">{r.text}</span>
                      <span style={{ textAlign: "right" }}>
                        {r.out > 0 && <b className="t-out" style={{ display: "block" }}>Out · Dr {money(r.out)}</b>}
                        {r.in > 0 && <b className="t-in" style={{ display: "block" }}>In · Cr {money(r.in)}</b>}
                      </span>
                    </div>
                    <div className="lr-bot">
                      <span>
                        {dateText(r.date)} · {r.ref}
                        {r.kind ? ` · ${KIND_LABEL[r.kind]}` : ""}
                        {r.cancelled ? " · Cancelled" : ""}
                      </span>
                      <span>Bal {drCr(r.balance)}</span>
                    </div>
                  </li>
                ))}
                {lastPage && <li className="list-row static bal">
                  <div className="lr-top">
                    <span className="lr-mid">
                      <b>Opening balance</b>
                      <span className="stmt-row-sub">{range.from ? `brought forward to ${dateText(range.from)}` : "as entered for the party"}</span>
                    </span>
                    <b className={tone(opening)}>{drCr(opening)}</b>
                  </div>
                </li>}
              </ul>
              <Pager pg={pg} />
            </>
          )}
        </PullScroll>
      </div>
    </div>
  );
}
