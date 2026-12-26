import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { dateText, money, todayLocal } from "./format";
import { Icon } from "./icons";
import { PdfActions } from "./pdf";
import { WAYS, WholesaleParties, type PayWay } from "./WholesaleParties";
import { Empty, PullScroll, Sheet, Spinner, useBack } from "./ui";

/** One channel's figures for a day or the period, as /sales-by-date sends them. */
type Ch = { sales: number; profit: number; costed: number; marginPct: number | null; sharePct: number | null };
type Tot = Ch & { pending: number };
/** Wholesale by how it was sold; missing from portals before this was added. */
type WPay = { cash: number; bank: number; credit: number; unknown: number; freight: number };
type Day = { date: string; status: string; retail: Ch; wholesale: Ch; total: Tot; wholesalePay?: WPay };
type Answer = { from: string; to: string; today: string; rows: Day[]; total: { days: number; retail: Ch; wholesale: Ch; total: Tot; wholesalePay?: WPay } };

type Preset = "today" | "yesterday" | "week" | "month" | "lastmonth" | "custom";
const PRESETS: [Preset, string][] = [
  ["today", "Today"],
  ["yesterday", "Yesterday"],
  ["week", "Last 7 days"],
  ["month", "This month"],
  ["lastmonth", "Last month"],
  ["custom", "Custom"],
];
const KEY = "hs_datewise_period";

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function shift(s: string, days: number) {
  const [y, m, d] = s.split("-").map(Number);
  return iso(new Date(y, m - 1, d + days));
}
function rangeOf(p: Preset, today: string, custom: { from: string; to: string }) {
  const [y, m] = today.split("-").map(Number);
  if (p === "today") return { from: today, to: today };
  if (p === "yesterday") return { from: shift(today, -1), to: shift(today, -1) };
  if (p === "week") return { from: shift(today, -6), to: today };
  if (p === "month") return { from: `${y}-${pad(m)}-01`, to: today };
  if (p === "lastmonth") return { from: iso(new Date(y, m - 2, 1)), to: iso(new Date(y, m - 1, 0)) };
  return custom.from > custom.to ? { from: custom.to, to: custom.from } : custom;
}
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const weekday = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return WEEKDAY[new Date(y, m - 1, d).getDay()];
};
const dmy = (s: string) => s.split("-").reverse().join("-");
/** ₹1.2L, ₹12k */
function short(n: number) {
  const a = Math.abs(n);
  const sign = n < 0 ? "−" : "";
  if (a >= 1e7) return sign + "₹" + (a / 1e7).toFixed(1).replace(/\.0$/, "") + "Cr";
  if (a >= 1e5) return sign + "₹" + (a / 1e5).toFixed(1).replace(/\.0$/, "") + "L";
  if (a >= 1e3) return sign + "₹" + (a / 1e3).toFixed(a >= 1e4 ? 0 : 1).replace(/\.0$/, "") + "k";
  return sign + "₹" + Math.round(a);
}
const pct = (v: number | null) => (v === null ? "–" : `${v}%`);
/** "Profit ₹1,200 · 14.5%" or "Cost pending" when no sale of it has a cost yet */
const profitText = (c: Ch) => (c.sales === 0 ? "No sales" : c.costed === 0 ? "Cost pending" : `Profit ${short(c.profit)} · ${pct(c.marginPct)}`);

/** Wholesale sold in cash, in bank / UPI and on credit. */
function WholesaleSplit({ p, onOpen }: { p?: WPay; onOpen: (way: PayWay) => void }) {
  if (!p || !(p.cash || p.bank || p.credit || p.unknown)) return null;
  return (
    <div className="dw-pay">
      <div className="dw-pay-h">Wholesale sold in{p.freight ? ` (with ${money(p.freight)} freight)` : ""} · tap for parties</div>
      <div className="dw-pay-row">
        {WAYS.map(([k, label]) => (
          <button key={k} type="button" onClick={() => onOpen(k)} aria-label={`${label} ${money(p[k])}: show parties`}>
            <small>{label}</small>
            <b className={k === "credit" && p.credit > 0 ? "t-out" : ""}>{money(p[k])}</b>
          </button>
        ))}
      </div>
      {!!p.unknown && <small className="dw-pay-n">{money(p.unknown)} has no cash or bank recorded.</small>}
    </div>
  );
}

function readSaved(): { p: Preset; from: string; to: string } | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return v && typeof v.p === "string" ? v : null;
  } catch {
    return null;
  }
}

/** Date-wise sales: retail, wholesale and profit for every day of a chosen period, with % share and margin. */
export function DailySales({ active, onClose }: { active: boolean; onClose: () => void }) {
  const today = todayLocal();
  const saved = useRef(readSaved()).current;
  const [preset, setPreset] = useState<Preset>(saved?.p ?? "month");
  const [custom, setCustom] = useState({ from: saved?.from ?? shift(today, -29), to: saved?.to ?? today });
  // custom dates are typed first and used once Apply is tapped
  const [draft, setDraft] = useState(custom);
  const [data, setData] = useState<Answer | null>(null);
  const [err, setErr] = useState("");
  const [day, setDay] = useState<Day | null>(null);
  // the parties behind a "Wholesale sold in" figure, for the period or one day
  const [who, setWho] = useState<{ way: PayWay | null; from: string; to: string }>({ way: null, from: today, to: today });
  const seq = useRef(0);
  useBack(active && !day, onClose);

  const range = rangeOf(preset, today, custom);
  const load = useCallback(async () => {
    const n = ++seq.current;
    setErr("");
    try {
      const r = await api<Answer>(`/sales-by-date?from=${range.from}&to=${range.to}`, { timeoutMs: 40000 });
      if (n === seq.current) setData(r);
    } catch (e) {
      if (n === seq.current) setErr((e as { status?: number }).status === 404 ? "Date-wise sales need the latest portal update." : (e as Error).message);
    }
  }, [range.from, range.to]);
  useEffect(() => {
    setData(null);
    load();
    localStorage.setItem(KEY, JSON.stringify({ p: preset, ...custom }));
  }, [load, preset, custom]);

  const pick = (p: Preset) => {
    if (p === "custom") setDraft(rangeOf(preset, today, custom));
    setPreset(p);
  };

  const t = data?.total;
  const rows = data?.rows ?? [];
  // the chart: oldest day on the left, every date in the period (no-sale days show as gaps), up to 62 days
  const chartDays: { date: string; d?: Day }[] = [];
  if (data && data.from <= data.to) {
    const by = new Map(rows.map((r) => [r.date, r]));
    const last = data.to > data.today ? data.today : data.to;
    for (let d = data.from, i = 0; d <= last && i < 62; d = shift(d, 1), i++) chartDays.push({ date: d, d: by.get(d) });
  }
  const showChart = chartDays.length > 1 && chartDays.length <= 62 && rows.length > 0;
  const max = Math.max(1, ...rows.map((r) => r.total.sales));
  const best = rows.reduce<Day | null>((a, r) => (!a || r.total.sales > a.total.sales ? r : a), null);
  const avg = t && t.days ? t.total.sales / t.days : 0;

  return (
    <div className="layer">
      <div className="screen">
        <header className="bar">
          <button type="button" className="icon-btn" aria-label="Back" onClick={onClose}>
            <Icon name="back" size={24} />
          </button>
          <h1>Date-wise sales</h1>
        </header>
        <PullScroll onRefresh={load}>
          <div className="pad top">
            <div className="chips scroll-x" role="group" aria-label="Period">
              {PRESETS.map(([k, label]) => (
                <button key={k} type="button" className={"chip-btn" + (preset === k ? " on" : "")} aria-pressed={preset === k} onClick={() => pick(k)}>
                  {label}
                </button>
              ))}
            </div>
            {preset === "custom" && (
              <div className="dw-custom">
                <div className="row2">
                  <label className="field">
                    <span>From date</span>
                    <input className="input" type="date" value={draft.from} max={draft.to || today} onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))} />
                  </label>
                  <label className="field">
                    <span>To date</span>
                    <input className="input" type="date" value={draft.to} min={draft.from || undefined} max={today} onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))} />
                  </label>
                </div>
                <button type="button" className="btn primary block" disabled={!draft.from || !draft.to || (draft.from === custom.from && draft.to === custom.to)} onClick={() => setCustom(draft)}>
                  Apply filter
                </button>
              </div>
            )}
            <div className="dw-period">
              <Icon name="calendar" size={16} />
              {range.from === range.to ? `${weekday(range.from)}, ${dateText(range.from)}` : `${dmy(range.from)} to ${dmy(range.to)}`}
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

          {t && (
            <>
              <div className="panel dw-sum">
                <div className="dw-total">
                  <div className="fig-l">Total sales{t.days > 1 ? ` · ${t.days} days` : ""}</div>
                  <div className="fig-v big">{money(t.total.sales)}</div>
                  <div className="dw-profit">
                    <span>
                      Gross profit <b className={t.total.profit < 0 ? "t-out" : "t-in"}>{t.total.costed ? money(t.total.profit) : "–"}</b>
                    </span>
                    <span className={"dw-badge" + (t.total.costed ? (t.total.profit < 0 ? " bad" : "") : " muted")}>{t.total.costed ? `${pct(t.total.marginPct)} margin` : "Cost pending"}</span>
                  </div>
                </div>
                {t.total.sales > 0 && (
                  <div className="dw-split" aria-label={`Retail ${pct(t.retail.sharePct)}, wholesale ${pct(t.wholesale.sharePct)}`}>
                    <i className="r" style={{ width: `${t.retail.sharePct ?? 0}%` }} />
                    <i className="w" style={{ width: `${t.wholesale.sharePct ?? 0}%` }} />
                  </div>
                )}
                <div className="figs">
                  <div>
                    <div className="fig-l">
                      <i className="dw-sw r" /> Retail · {pct(t.retail.sharePct)}
                    </div>
                    <div className="fig-v">{money(t.retail.sales)}</div>
                    <div className="fig-s">{profitText(t.retail)}</div>
                  </div>
                  <div>
                    <div className="fig-l">
                      <i className="dw-sw w" /> Wholesale · {pct(t.wholesale.sharePct)}
                    </div>
                    <div className="fig-v">{money(t.wholesale.sales)}</div>
                    <div className="fig-s">{profitText(t.wholesale)}</div>
                  </div>
                  {t.days > 1 && (
                    <>
                      <div>
                        <div className="fig-l">Average a day</div>
                        <div className="fig-v">{money(Math.round(avg))}</div>
                        <div className="fig-s">On {t.days} days with sales</div>
                      </div>
                      <div>
                        <div className="fig-l">Best day</div>
                        <div className="fig-v">{best ? money(best.total.sales) : "–"}</div>
                        <div className="fig-s">{best ? `${weekday(best.date)}, ${dateText(best.date)}` : ""}</div>
                      </div>
                    </>
                  )}
                </div>
                <WholesaleSplit p={t.wholesalePay} onOpen={(way) => setWho({ way, from: data!.from, to: data!.to })} />
                {t.total.pending > 0 && <div className="dw-warn">Profit is incomplete: {money(t.total.pending)} of sales has no cost entered yet. Margin % is worked out on the sales with a cost.</div>}
              </div>

              {showChart && (
                <div className="panel" style={{ marginTop: 12 }}>
                  <div className="mchart-legend">
                    <span><i className="sw retail" /> Retail</span>
                    <span><i className="sw wholesale" /> Wholesale</span>
                    <span className="dw-grow" />
                    <span>Tap a day</span>
                  </div>
                  <div className={"dw-chart" + (chartDays.length > 16 ? " dense" : "")} role="img" aria-label="Sales by day">
                    {chartDays.map(({ date, d }) => (
                      <button type="button" key={date} className="dw-col" disabled={!d} onClick={() => d && setDay(d)} aria-label={d ? `${dateText(date)}: ${money(d.total.sales)}` : `${dateText(date)}: no sales`}>
                        <span className="dw-stack" style={{ height: `${d ? Math.max(2, (d.total.sales / max) * 100) : 0}%` }}>
                          {d && d.wholesale.sales > 0 && <i className="w" style={{ flexGrow: d.wholesale.sales }} />}
                          {d && d.retail.sales > 0 && <i className="r" style={{ flexGrow: d.retail.sales }} />}
                        </span>
                        <small>{Number(date.slice(8))}</small>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="section-head pad">
                <h2>Day by day</h2>
                <small className="dw-count">{rows.length ? `${rows.length} ${rows.length === 1 ? "day" : "days"}` : ""}</small>
              </div>
              {!rows.length && <Empty title="No sales in this period" text="Pick another period or dates above." />}
              <ul className="dw-list">
                {rows.map((r) => (
                  <li key={r.date}>
                    <button type="button" onClick={() => setDay(r)}>
                      <div className="dw-top">
                        <span className="dw-date">
                          <b>{Number(r.date.slice(8))}</b>
                          <small>{weekday(r.date)}</small>
                        </span>
                        <span className="dw-grow">
                          <b>{dateText(r.date)}</b>
                          <small className="dw-sub">{r.total.costed ? `Profit ${money(r.total.profit)}` : "Cost pending"}{r.total.costed && r.total.pending > 0 ? " · part pending" : ""}</small>
                        </span>
                        <span className="dw-amt">
                          <b>{money(r.total.sales)}</b>
                          <span className={"dw-badge" + (r.total.costed ? (r.total.profit < 0 ? " bad" : "") : " muted")}>{r.total.costed ? pct(r.total.marginPct) : "–"}</span>
                        </span>
                      </div>
                      <div className="dw-split thin">
                        <i className="r" style={{ width: `${r.retail.sharePct ?? 0}%` }} />
                        <i className="w" style={{ width: `${r.wholesale.sharePct ?? 0}%` }} />
                      </div>
                      <div className="dw-grid">
                        <span>
                          <small><i className="dw-sw r" /> Retail · {pct(r.retail.sharePct)}</small>
                          <b>{money(r.retail.sales)}</b>
                        </span>
                        <span>
                          <small><i className="dw-sw w" /> Wholesale · {pct(r.wholesale.sharePct)}</small>
                          <b>{money(r.wholesale.sales)}</b>
                        </span>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
              {rows.length > 0 && (
                <div className="pad" style={{ marginTop: 14 }}>
                  <div className="cap" style={{ margin: "0 2px 6px" }}>Daily sales &amp; profit PDF</div>
                  <PdfActions q={{ doc: "report", report: "daily", from: data!.from, to: data!.to }} title={`Daily sales & profit ${dmy(data!.from)} to ${dmy(data!.to)}`} />
                </div>
              )}
              <div className="foot-note">Share % = part of the day&apos;s total sales. Margin % = gross profit ÷ sales with a cost entered. Tap a day for its details and Daily Report PDF.</div>
            </>
          )}
        </PullScroll>
      </div>

      {/* pages open under sheets, so the day steps aside while its parties are shown and comes back after */}
      <Sheet open={!!day && !who.way} title={day ? `${weekday(day.date)}, ${dateText(day.date)}` : ""} onClose={() => setDay(null)}>
        {day && (
          <div className="dw-day">
            <div className="dw-day-top">
              <div>
                <div className="fig-l">Total sales</div>
                <div className="fig-v big">{money(day.total.sales)}</div>
              </div>
              <div className="dw-day-profit">
                <div className="fig-l">Gross profit</div>
                <b className={day.total.profit < 0 ? "t-out" : "t-in"}>{day.total.costed ? money(day.total.profit) : "Pending"}</b>
                <span className={"dw-badge" + (day.total.costed ? (day.total.profit < 0 ? " bad" : "") : " muted")}>{day.total.costed ? `${pct(day.total.marginPct)} margin` : "Cost pending"}</span>
              </div>
            </div>
            <div className="dw-split">
              <i className="r" style={{ width: `${day.retail.sharePct ?? 0}%` }} />
              <i className="w" style={{ width: `${day.wholesale.sharePct ?? 0}%` }} />
            </div>
            {(
              [
                ["Retail", "r", day.retail],
                ["Wholesale", "w", day.wholesale],
              ] as const
            ).map(([label, k, c]) => (
              <div key={label} className="dw-day-row">
                <span>
                  <b>
                    <i className={"dw-sw " + k} /> {label}
                  </b>
                  <small>{pct(c.sharePct)} of sales</small>
                </span>
                <span>
                  <b>{money(c.sales)}</b>
                  <small>{c.sales === 0 ? "No sales" : c.costed ? `Profit ${money(c.profit)} · ${pct(c.marginPct)}` : "Cost pending"}</small>
                </span>
              </div>
            ))}
            <WholesaleSplit p={day.wholesalePay} onOpen={(way) => setWho({ way, from: day.date, to: day.date })} />
            {day.total.pending > 0 && <p className="hint dw-day-note">{money(day.total.pending)} of this day&apos;s sales has no cost entered, so it is not in the profit.</p>}
            <div className="cap dw-day-cap">Daily Report PDF (4 pages)</div>
            <PdfActions q={{ doc: "dailyreport", date: day.date }} title={`Daily report ${dmy(day.date)}`} />
          </div>
        )}
      </Sheet>
      <WholesaleParties way={who.way} from={who.from} to={who.to} onClose={() => setWho((w) => ({ ...w, way: null }))} />
    </div>
  );
}
