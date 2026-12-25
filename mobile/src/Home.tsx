import { useCallback, useEffect, useRef, useState } from "react";
import { api, canEdit, type Me, type Party } from "./api";
import { dateText, money, nice } from "./format";
import { Icon, type IconName } from "./icons";
import { Fold, PullScroll, Spinner } from "./ui";
import { MoreButton } from "./nav";
import { TodayList, type TodayKind } from "./TodayList";
import { PartyList } from "./Parties";
import { Inventory, type Show } from "./Inventory";
import { DailySales } from "./DailySales";

/** Every shortcut opens a page (a list), never an entry form: "New sale" etc. are on those pages. */
export type Go = (where: "sales" | "purchase" | "receipt" | "payment" | "parties" | "reports", party?: Party) => void;

type Summary = {
  today: string;
  sales: { total: number; retail: number; wholesale: number; profit: number; costedSales?: number; pendingSales?: number; cash: number; bank: number; credit: number };
  moneyIn: number;
  moneyOut: number;
  receipts: number;
  expenses: number;
  purchases: number;
  cash: number;
  bank: number;
  toReceive: number;
  toPay: number;
  stockValue: number;
  /** items low on stock, and items below zero (portals from 1.0.36) */
  stockAlerts?: { low: number; negative: number };
  /** today's returns (portals from 1.0.15) */
  returns?: { sales: number; purchases: number; refundsOut: number; refundsIn: number };
  week: { date: string; label: string; sales: number; retail?: number; wholesale?: number }[];
  recent: { id: number; number: string; type: string; label: string; date: string; amount: number; party: string | null; cancelled: boolean }[];
};

const ACTIONS: { go: Parameters<Go>[0]; label: string; icon: IconName; c: string }[] = [
  { go: "sales", label: "Sales", icon: "sales", c: "bg-sale" },
  { go: "purchase", label: "Purchases", icon: "purchase", c: "bg-purchase" },
  { go: "parties", label: "Parties", icon: "customers", c: "bg-sale" },
  { go: "receipt", label: "Receipts", icon: "arrowIn", c: "bg-in" },
  { go: "payment", label: "Payments", icon: "arrowOut", c: "bg-out" },
  { go: "reports", label: "Reports", icon: "reports", c: "bg-purchase" },
];
const KIND: Record<string, { icon: IconName; c: string }> = {
  SALE: { icon: "sales", c: "bg-sale" },
  PURCHASE: { icon: "purchase", c: "bg-purchase" },
  RECEIPT: { icon: "arrowIn", c: "bg-in" },
  PAYMENT: { icon: "arrowOut", c: "bg-out" },
  EXPENSE: { icon: "expense", c: "bg-out" },
};
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dayName = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return WEEKDAY[new Date(y, m - 1, d).getDay()];
};
/** ₹1.2L, ₹12k */
function short(n: number) {
  const a = Math.abs(n);
  if (a >= 1e7) return "₹" + (n / 1e7).toFixed(1).replace(/\.0$/, "") + "Cr";
  if (a >= 1e5) return "₹" + (n / 1e5).toFixed(1).replace(/\.0$/, "") + "L";
  if (a >= 1e3) return "₹" + (n / 1e3).toFixed(a >= 1e4 ? 0 : 1).replace(/\.0$/, "") + "k";
  return "₹" + Math.round(n);
}

/** Home: today at a glance, money now, quick entries and the latest entries. */
export function Home({ me, active, go }: { me: Me; active: boolean; go: Go }) {
  const [s, setS] = useState<Summary | null>(null);
  const [err, setErr] = useState("");
  const [, setBusy] = useState(false);
  // a figure tapped: the entries behind it, or the parties behind To receive / To pay
  const [today, setToday] = useState<TodayKind | null>(null);
  const [owed, setOwed] = useState<"receivable" | "payable" | null>(null);
  const [stock, setStock] = useState<Show | null>(null); // Inventory, opened on this filter
  const [dateWise, setDateWise] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const n = ++seq.current;
    setBusy(true);
    setErr("");
    try {
      const r = await api<Summary>("/summary");
      if (n === seq.current) setS(r);
    } catch (e) {
      // an older portal has no Home figures yet: the rest of the app still works
      if (n === seq.current) setErr((e as { status?: number }).status === 404 ? "Home figures need the latest portal update." : (e as Error).message);
    } finally {
      if (n === seq.current) setBusy(false);
    }
  }, []);
  // refresh each time Home is shown, so new entries are counted
  useEffect(() => {
    if (active) load();
  }, [active, load]);

  const max = Math.max(1, ...(s?.week.map((w) => w.sales) ?? [0]));
  const hour = new Date().getHours();

  return (
    <div className="screen">
      <PullScroll onRefresh={load}>
        <div className="home-head">
          <img src="hs-logo.png" alt="Husaini Shop" />
          <span className="grow" />
          {/* Inventory where Refresh used to be; Home still refreshes when pulled down */}
          <button type="button" className="inv-btn" aria-label="Inventory: stock in hand" onClick={() => setStock("all")}>
            <Icon name="stock" size={19} />
            <span>Inventory</span>
          </button>
          <MoreButton label />
        </div>
        <div className="home-title">
          <h1>
            Good {hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening"}, {me.user.name.split(" ")[0]}
          </h1>
          <small>{dateText(s?.today ?? me.today)}</small>
        </div>

        {s?.stockAlerts && <StockBar {...s.stockAlerts} onOpen={setStock} />}

        {!canEdit(me) && (
          <div className="pad" style={{ marginTop: 12 }}>
            <button type="button" className="btn ghost block" onClick={() => go("reports")}>
              <Icon name="reports" size={19} /> Reports &amp; PDFs
            </button>
            <div className="hint" style={{ marginTop: 6 }}>View-only login: you can see everything and download PDFs. Adding or changing entries is turned off.</div>
          </div>
        )}
        <div className="actions" hidden={!canEdit(me)}>
          {ACTIONS.map((a) => (
            <button type="button" key={a.go} className="action" onClick={() => go(a.go)}>
              <span className={"dot " + a.c}>
                <Icon name={a.icon} />
              </span>
              {a.label}
            </button>
          ))}
        </div>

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
            {/* Today stays open; the rest opens with a tap and shows its key figure on the closed header */}
            <Fold id="home-today" defaultOpen title="Today" tone="bg-sale" icon={<Icon name="calendar" />} summary={`Sales ${money(s.sales.total)}`}>
              <div className="figs">
                <Fig onClick={() => setToday("sales")} label="Sales" value={money(s.sales.total)} tone="t-sale" sub={(s.returns?.sales ?? 0) > 0 ? `Less returns ${money(s.returns!.sales)}` : s.sales.costedSales === 0 && s.sales.total > 0 ? "Cost pending" : `Profit ${money(s.sales.profit)}${(s.sales.pendingSales ?? 0) > 0 ? " · part pending" : ""}`} />
                <Fig onClick={() => setToday("purchases")} label="Purchases" value={money(s.purchases)} tone="t-purchase" sub={(s.returns?.purchases ?? 0) > 0 ? `Less returns ${money(s.returns!.purchases)}` : `Expenses ${money(s.expenses)}`} />
                <Fig onClick={() => setToday("in")} label="Money in" value={money(s.moneyIn)} tone="t-in" sub={(s.returns?.refundsIn ?? 0) > 0 ? `Receipts ${money(s.receipts)} · refunds ${money(s.returns!.refundsIn)}` : `Receipts ${money(s.receipts)}`} />
                <Fig onClick={() => setToday("out")} label="Money out" value={money(s.moneyOut)} tone="t-out" sub={(s.returns?.refundsOut ?? 0) > 0 ? `Incl. refunds ${money(s.returns!.refundsOut)}` : "Payments + expenses"} />
              </div>
              <DateWiseLink onClick={() => setDateWise(true)} />
            </Fold>

            <Fold id="home-balances" title="Balances" tone="bg-in" icon={<Icon name="bank" />} summary={`Cash ${short(s.cash)} · Bank ${short(s.bank)}`}>
              <div className="figs">
                <Fig label="Cash in hand" value={money(s.cash)} />
                <Fig label="In bank / UPI" value={money(s.bank)} />
                <Fig onClick={() => setOwed("receivable")} label="Receivable (In)" value={money(s.toReceive)} tone="t-in" />
                <Fig onClick={() => setOwed("payable")} label="Payable (Out)" value={money(s.toPay)} tone="t-out" />
                <Fig wide label="Stock value (at cost)" value={money(s.stockValue)} />
              </div>
            </Fold>

            <Fold id="home-week" title="Last 7 days" tone="bg-purchase" icon={<Icon name="sales" />} summary={`Sales ${short(s.week.reduce((a, w) => a + w.sales, 0))}`}>
              <div className="cap" style={{ margin: "12px 14px 0" }}>
                <span>Sales, last 7 days</span>
                <span>{money(s.week.reduce((a, w) => a + w.sales, 0))}</span>
              </div>
              <div className="week">
                {s.week.map((w, i) => {
                  // older portals send only the day total: show it as one retail-coloured bar
                  const r = w.retail ?? w.sales, ws = w.wholesale ?? 0;
                  return (
                    <div key={w.date} className={i === s.week.length - 1 ? "today" : ""} title={`${w.label}: retail ${money(r)} + wholesale ${money(ws)} = ${money(w.sales)}`}>
                      <small style={{ fontSize: 10.5, color: "var(--muted)" }}>{w.sales > 0 ? short(w.sales) : ""}</small>
                      <span className="stack" style={{ height: `${Math.max(2, (w.sales / max) * 78)}%` }}>
                        {r > 0 && <i className="r" style={{ height: `${(r / Math.max(w.sales, 1)) * 100}%` }} />}
                        {ws > 0 && <i className="w" style={{ height: `${(ws / Math.max(w.sales, 1)) * 100}%` }} />}
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="week-l">
                {s.week.map((w) => (
                  <span key={w.date}>{dayName(w.date)}</span>
                ))}
              </div>
              <div className="week-key">
                <span>
                  <i className="r" />
                  Retail {short(s.week.reduce((a, w) => a + (w.retail ?? w.sales), 0))}
                </span>
                <span>
                  <i className="w" />
                  Wholesale {short(s.week.reduce((a, w) => a + (w.wholesale ?? 0), 0))}
                </span>
              </div>
              <DateWiseLink onClick={() => setDateWise(true)} />
            </Fold>

            {s.recent.length > 0 && (
              <Fold id="home-recent" title="Latest entries" tone="bg-brand" icon={<Icon name="history" />} summary={`${s.recent.length} ${s.recent.length === 1 ? "entry" : "entries"}`}>
                {s.recent.map((r) => {
                  const k = KIND[r.type] ?? KIND.SALE;
                  return (
                    <div key={r.id} className={"rrow" + (r.cancelled ? " off" : "")}>
                      <span className={"rdot " + k.c}>
                        <Icon name={k.icon} />
                      </span>
                      <div>
                        <b>{nice(r.party) || r.label}</b>
                        <small>
                          {r.party ? `${r.label} · ` : ""}
                          {r.number} · {dateText(r.date).replace(/ \d{4}$/, "")}
                        </small>
                      </div>
                      <span className="amt">{r.amount < 0 ? `− ${money(-r.amount)}` : money(r.amount)}</span>
                    </div>
                  );
                })}
              </Fold>
            )}
            <div className="foot-note">Tap a section to open it, and a figure to see the entries behind it. Stock is under Inventory at the top; reports and edits are in More. Pull down to refresh.</div>
          </>
        )}
      </PullScroll>
      {stock && <Inventory active={active} start={stock} onClose={() => (setStock(null), load())} />}
      {dateWise && <DailySales active={active} onClose={() => setDateWise(false)} />}
      {today && <TodayList kind={today} active={active} editor={canEdit(me)} onClose={() => setToday(null)} />}
      {owed && <PartyList show={owed} active={active} onClose={() => setOwed(null)} onMoney={canEdit(me) ? (k, p) => go(k === "RECEIPT" ? "receipt" : "payment", p) : undefined} />}
    </div>
  );
}

/** Reminder of items low on stock or below zero; not shown when there are none. Opens those items. */
function StockBar({ low, negative, onOpen }: { low: number; negative: number; onOpen: (show: Show) => void }) {
  if (!low && !negative) return null;
  return (
    <button type="button" className={"stock-bar" + (negative ? " short" : "")} onClick={() => onOpen(low ? "low" : "short")}>
      <Icon name="stock" size={20} />
      <span>
        <b>{[negative > 0 && `${negative} below zero`, low > 0 && `${low} low on stock`].filter(Boolean).join(" · ")}</b>
        <small>{negative ? "Check the count or add the missing purchase" : "Time to buy these items again"}</small>
      </span>
      <Icon name="chevron" size={16} />
    </button>
  );
}

function Fig({ label, value, sub, tone, wide, onClick }: { label: string; value: string; sub?: string; tone?: string; wide?: boolean; onClick?: () => void }) {
  const inner = (
    <>
      <div className="fig-l">
        {label}
        {onClick && <Icon name="chevron" size={13} />}
      </div>
      <div className={"fig-v " + (tone ?? "")}>{value}</div>
      {sub && <div className="fig-s">{sub}</div>}
    </>
  );
  // a tappable figure opens the entries it is made of
  return onClick ? (
    <button type="button" className={"fig-btn" + (wide ? " wide" : "")} onClick={onClick}>
      {inner}
    </button>
  ) : (
    <div className={wide ? "wide" : undefined}>{inner}</div>
  );
}

/** Opens Date-wise sales: retail, wholesale and profit day by day, with a date filter and percentages. */
function DateWiseLink({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="dw-link" onClick={onClick}>
      <Icon name="calendar" size={18} />
      <span>
        <b>Date-wise sales &amp; profit</b>
        <small>Retail · Wholesale · Profit · % by date</small>
      </span>
      <Icon name="chevron" size={16} />
    </button>
  );
}
