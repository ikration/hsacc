import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { dateText, money, nice } from "./format";
import { Icon } from "./icons";
import { Empty, Pager, PullScroll, Spinner, useBack, usePages } from "./ui";
import { DetailSheet } from "./VoucherTab";

export type TodayKind = "sales" | "purchases" | "in" | "out";
type Line = { key: string; open: { kind: "sale" | "purchase"; id: number } | null; title: string; sub: string; amount: number; tag?: string; extra: { label: string; amount: number } | null };
type Data = { kind: TodayKind; date: string; total: number; profit: number | null; pending: number; sections: { title: string; total: number; lines: Line[] }[] };

const TITLE: Record<TodayKind, string> = { sales: "Today's sales", purchases: "Today's purchases", in: "Money in today", out: "Money out today" };
const TONE: Record<TodayKind, string> = { sales: "t-sale", purchases: "t-purchase", in: "t-in", out: "t-out" };
const EMPTY: Record<TodayKind, string> = { sales: "No sales today", purchases: "No purchases today", in: "No money received today", out: "No money paid today" };

/** The entries behind a "Today" figure on Home: the total at the top equals the figure. Sales and purchases open their invoice. */
export function TodayList({ kind, active, editor, onClose }: { kind: TodayKind; active: boolean; editor: boolean; onClose: () => void }) {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<Line["open"]>(null);
  useBack(active && !open, onClose);

  const load = useCallback(async () => {
    setErr("");
    try {
      setD(await api<Data>(`/today?kind=${kind}`));
    } catch (e) {
      setErr((e as { status?: number }).status === 404 ? "This list needs the latest portal update." : (e as Error).message);
    }
  }, [kind]);
  useEffect(() => {
    load();
  }, [load]);

  const count = d?.sections.reduce((a, s) => a + s.lines.length, 0) ?? 0;
  // 10 entries a page across the sections; each section's heading shows above its entries on the page
  const flat = useMemo(() => (d?.sections ?? []).flatMap((s) => s.lines.map((l) => ({ s, l }))), [d]);
  const pg = usePages(flat);
  const onPage = pg.rows.reduce<{ s: Data["sections"][number]; lines: Line[] }[]>((a, x) => {
    const last = a[a.length - 1];
    if (last && last.s === x.s) last.lines.push(x.l);
    else a.push({ s: x.s, lines: [x.l] });
    return a;
  }, []);
  return (
    <div className="layer">
      <div className="screen">
        <header className="bar">
          <button type="button" className="icon-btn" aria-label="Back" onClick={onClose}>
            <Icon name="back" size={24} />
          </button>
          <h1>{TITLE[kind]}</h1>
        </header>
        <PullScroll onRefresh={load}>
          {err && (
            <div className="pad top">
              <div className="error-box">
                {err}{" "}
                <button type="button" className="link" onClick={load}>
                  Try again
                </button>
              </div>
            </div>
          )}
          {!d && !err && <Spinner />}
          {d && (
            <>
              <div className="panel figs" style={{ marginTop: 14 }}>
                <div className="wide">
                  <div className="fig-l">
                    Total · {dateText(d.date)} · {count} {count === 1 ? "entry" : "entries"}
                  </div>
                  <div className={"fig-v big " + TONE[kind]}>{money(d.total)}</div>
                  {kind === "sales" && d.profit !== null && (
                    <div className={"fig-s" + (d.pending > 0 ? " warn" : "")}>
                      Profit {money(d.profit)}
                      {d.pending > 0 ? ` · cost pending on ${money(d.pending)}` : ""}
                    </div>
                  )}
                </div>
                {d.sections.length > 1 &&
                  d.sections.map((s) => (
                    <div key={s.title}>
                      <div className="fig-l">{s.title}</div>
                      <div className="fig-v">{money(s.total)}</div>
                    </div>
                  ))}
              </div>
              {count === 0 && <Empty title={EMPTY[kind]} text="Entries saved today show here." />}
              <div ref={pg.top} />
              {onPage.map(({ s, lines }) => (
                  <div key={s.title}>
                    <div className="cap">
                      <span>{s.title}</span>
                      <span>{money(s.total)}</span>
                    </div>
                    <ul className="list">
                      {lines.map((l) => {
                        const body = (
                          <>
                            <div className="lr-top">
                              <b className="lr-mid">
                                {l.tag && (
                                  <>
                                    <span className={l.tag === "Return" ? "tag-ret" : "tag-day"}>
                                      <Icon name={l.tag === "Return" ? "ret" : "calendar"} size={13} stroke={2.2} /> {l.tag}
                                    </span>{" "}
                                  </>
                                )}
                                {nice(l.title)}
                              </b>
                              <b className={TONE[kind]}>{money(l.amount)}</b>
                            </div>
                            <div className="lr-bot">
                              <span>{l.sub}</span>
                              {l.extra && (
                                <span>
                                  {l.extra.label} {money(l.extra.amount)}
                                </span>
                              )}
                            </div>
                          </>
                        );
                        return (
                          <li key={l.key}>
                            {l.open ? (
                              <button type="button" className="list-row" onClick={() => setOpen(l.open)}>
                                {body}
                              </button>
                            ) : (
                              <div className="list-row">{body}</div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              <Pager pg={pg} />
              <div className="foot-note">Pull down to refresh. Older days are in Sales, Purchase and Payments, and in More → Reports.</div>
            </>
          )}
        </PullScroll>
      </div>
      <DetailSheet path={open?.kind === "purchase" ? "/purchases" : "/sales"} id={open?.id ?? null} sale={open?.kind !== "purchase"} editor={editor} onClose={() => setOpen(null)} />
    </div>
  );
}
