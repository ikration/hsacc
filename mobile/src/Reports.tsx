import { useCallback, useEffect, useState } from "react";
import { api, type ChannelMonth, type Monthly } from "./api";
import { money, moneyShort, todayLocal } from "./format";
import { Icon, type IconName } from "./icons";
import { PdfActions, type PdfQuery } from "./pdf";
import { PullScroll, Sheet, Spinner, useBack } from "./ui";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthText = (m: string) => `${LONG[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
function monthRange(m: string) {
  const [y, mo] = m.split("-").map(Number);
  const last = new Date(y, mo, 0).getDate();
  const end = `${m}-${String(last).padStart(2, "0")}`;
  const today = todayLocal();
  return { from: `${m}-01`, to: end > today ? today : end };
}

type Doc = { label: string; sub: string; icon: IconName; q: (m: string) => PdfQuery };
// Every PDF the portal makes, for the chosen month where it has dates
const DOCS: Doc[] = [
  { label: "Monthly Sales & Margin", sub: "Retail + wholesale, month by month", icon: "reports", q: (m) => ({ doc: "salesmonthly", month: m, months: 12 }) },
  { label: "Retail day-end sales", sub: "Every retail day total of the month", icon: "calendar", q: (m) => ({ doc: "dayend", channel: "RETAIL", month: m }) },
  { label: "Wholesale day-end sales", sub: "Every wholesale day total of the month", icon: "calendar", q: (m) => ({ doc: "dayend", channel: "WHOLESALE", month: m }) },
  { label: "Sales report", sub: "All sales of the month", icon: "sales", q: (m) => ({ doc: "sales", ...monthRange(m) }) },
  { label: "Sales profit report", sub: "Cost, profit and margin (internal)", icon: "sales", q: (m) => ({ doc: "report", report: "profit", ...monthRange(m) }) },
  { label: "Daily sales & profit", sub: "Day by day for the month", icon: "sales", q: (m) => ({ doc: "report", report: "daily", ...monthRange(m) }) },
  { label: "Wholesale: cash, bank, credit", sub: "How wholesale was sold, day by day", icon: "sales", q: (m) => ({ doc: "report", report: "wholesalepay", ...monthRange(m) }) },
  { label: "Purchases", sub: "All purchases of the month", icon: "purchase", q: (m) => ({ doc: "purchases", ...monthRange(m) }) },
  { label: "Receipts", sub: "Money received in the month", icon: "arrowIn", q: (m) => ({ doc: "money", dir: "in", ...monthRange(m) }) },
  { label: "Payments", sub: "Money paid in the month", icon: "arrowOut", q: (m) => ({ doc: "money", dir: "out", ...monthRange(m) }) },
  { label: "Expenses", sub: "Expenses of the month", icon: "expense", q: (m) => ({ doc: "expenses", ...monthRange(m) }) },
  { label: "Party balances", sub: "Receivable (In) and Payable (Out), now", icon: "customers", q: () => ({ doc: "parties" }) },
  { label: "Receivables", sub: "Receivable (In), at month end", icon: "customers", q: (m) => ({ doc: "report", report: "receivable", ...monthRange(m) }) },
  { label: "Payables", sub: "Payable (Out), at month end", icon: "customers", q: (m) => ({ doc: "report", report: "payable", ...monthRange(m) }) },
  { label: "Inventory / stock report", sub: "Stock and value, at month end", icon: "stock", q: (m) => ({ doc: "stock", date: monthRange(m).to }) },
  { label: "Cash & bank", sub: "Balance of every account, now", icon: "bank", q: () => ({ doc: "accounts" }) },
  { label: "Expenses by category", sub: "For the month", icon: "expense", q: (m) => ({ doc: "report", report: "expenses", ...monthRange(m) }) },
];

const marginText = (c: ChannelMonth) => (c.sales === 0 ? "–" : c.margin === null ? "Cost pending" : moneyShort(c.margin));

/** Reports & PDFs: the Monthly Sales & Margin report and a PDF of every report, for a chosen month. */
export function Reports({ active, onClose }: { active: boolean; onClose: () => void }) {
  const [month, setMonth] = useState(todayLocal().slice(0, 7));
  const [months, setMonths] = useState(12);
  const [data, setData] = useState<Monthly | null>(null);
  const [err, setErr] = useState("");
  const [doc, setDoc] = useState<Doc | null>(null);
  useBack(active && !doc, onClose);

  const load = useCallback(async () => {
    setErr("");
    try {
      setData(await api<Monthly>(`/monthly?month=${month}&months=${months}`));
    } catch (e) {
      setErr((e as { status?: number }).status === 404 ? "Monthly report needs the latest portal update." : (e as Error).message);
    }
  }, [month, months]);
  useEffect(() => {
    load();
  }, [load]);

  const rows = data?.rows ?? [];
  const sel = rows[0];
  const max = Math.max(1, ...rows.flatMap((r) => [r.retail.sales, r.wholesale.sales]));
  const options = data?.options ?? [{ value: month, label: monthText(month) }];
  return (
    <div className="layer">
      <div className="screen">
        <header className="bar">
          <button type="button" className="icon-btn" aria-label="Back" onClick={onClose}>
            <Icon name="back" size={24} />
          </button>
          <h1>Reports &amp; PDFs</h1>
        </header>
        <PullScroll onRefresh={load}>
          <div className="pad top">
            <div className="row2">
              <label className="field">
                <span>Month</span>
                <select className="input" value={month} onChange={(e) => setMonth(e.target.value)}>
                  {(options.some((o) => o.value === month) ? options : [{ value: month, label: monthText(month) }, ...options]).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Compare</span>
                <select className="input" value={months} onChange={(e) => setMonths(Number(e.target.value))}>
                  <option value={6}>6 months</option>
                  <option value={12}>12 months</option>
                  <option value={24}>24 months</option>
                </select>
              </label>
            </div>
          </div>
          {err && (
            <div className="pad">
              <div className="error-box">
                {err}{" "}
                <button type="button" className="link" onClick={load}>
                  Try again
                </button>
              </div>
            </div>
          )}
          {!data && !err && <Spinner />}
          {sel && (
            <>
              <div className="section-head pad">
                <h2>Monthly Sales &amp; Margin</h2>
              </div>
              <div className="panel figs">
                <div>
                  <div className="fig-l">Retail · {monthText(sel.month)}</div>
                  <div className="fig-v">{money(sel.retail.sales)}</div>
                  <div className="fig-s">Margin {marginText(sel.retail)}</div>
                </div>
                <div>
                  <div className="fig-l">Wholesale</div>
                  <div className="fig-v">{money(sel.wholesale.sales)}</div>
                  <div className="fig-s">Margin {marginText(sel.wholesale)}</div>
                </div>
                <div className="wide">
                  <div className="fig-l">Total sales · total margin</div>
                  <div className="fig-v big">{money(sel.total.sales)}</div>
                  <div className={"fig-s" + (sel.total.complete ? "" : " warn")}>
                    Margin {marginText(sel.total)}
                    {sel.marginPct != null ? ` · ${sel.marginPct}%` : ""}
                    {!sel.total.complete && sel.total.sales > 0 ? ` · incomplete, ${money(sel.total.pending)} without cost` : ""}
                  </div>
                </div>
              </div>

              <div className="panel">
                <div className="mchart-legend">
                  <span><i className="sw retail" /> Retail</span>
                  <span><i className="sw wholesale" /> Wholesale</span>
                </div>
                <div className="mchart" role="img" aria-label="Retail and wholesale sales by month">
                  {[...rows].reverse().map((r) => (
                    <button type="button" key={r.month} className={"mcol" + (r.month === month ? " on" : "")} onClick={() => setMonth(r.month)} aria-label={`${monthText(r.month)}: retail ${money(r.retail.sales)}, wholesale ${money(r.wholesale.sales)}`}>
                      <span className="bars">
                        <i className="retail" style={{ height: `${(r.retail.sales / max) * 100}%` }} />
                        <i className="wholesale" style={{ height: `${(r.wholesale.sales / max) * 100}%` }} />
                      </span>
                      <small>{MON[Number(r.month.slice(5, 7)) - 1]}</small>
                    </button>
                  ))}
                </div>
              </div>

              <ul className="month-list">
                {rows.map((r) => (
                  <li key={r.month} className={r.month === month ? "on" : ""}>
                    <div className="ml-top">
                      <b>{r.label}</b>
                      <b>{money(r.total.sales)}</b>
                    </div>
                    <div className="ml-grid">
                      <span>Retail</span>
                      <span>{moneyShort(r.retail.sales)}</span>
                      <span className={r.retail.complete ? "" : "warn"}>{marginText(r.retail)}{!r.retail.complete && r.retail.margin !== null ? "*" : ""}</span>
                      <span>Wholesale</span>
                      <span>{moneyShort(r.wholesale.sales)}</span>
                      <span className={r.wholesale.complete ? "" : "warn"}>{marginText(r.wholesale)}{!r.wholesale.complete && r.wholesale.margin !== null ? "*" : ""}</span>
                      <span>Total</span>
                      <span>{moneyShort(r.total.sales)}</span>
                      <span className={r.total.complete ? "good" : "warn"}>
                        {marginText(r.total)}
                        {r.marginPct != null ? ` · ${r.marginPct}%` : ""}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
              {data && !data.total.total.complete && <p className="hint pad">* Margin incomplete: some sales have no cost entered (Cost pending). Those are counted in sales but not in the margin.</p>}
              <div className="pad">
                <PdfActions q={{ doc: "salesmonthly", month, months }} title={`Monthly sales report ${monthText(month)}`} />
              </div>
            </>
          )}

          <div className="section-head pad">
            <h2>PDF reports · {monthText(month)}</h2>
          </div>
          <ul className="menu">
            {DOCS.map((d) => (
              <li key={d.label}>
                <button type="button" onClick={() => setDoc(d)}>
                  <Icon name={d.icon} />
                  <span className="grow">
                    {d.label}
                    <small className="menu-sub block">{d.sub}</small>
                  </span>
                  <Icon name="download" size={18} />
                </button>
              </li>
            ))}
          </ul>
          <div style={{ height: 24 }} />
        </PullScroll>
      </div>
      <Sheet open={!!doc} title={doc?.label ?? ""} onClose={() => setDoc(null)}>
        {doc && (
          <>
            <p className="hint">{doc.sub}. {monthText(month)}. With the shop&apos;s name, logo and details from Settings.</p>
            <PdfActions q={doc.q(month)} title={`${doc.label} ${monthText(month)}`} />
          </>
        )}
      </Sheet>
    </div>
  );
}
