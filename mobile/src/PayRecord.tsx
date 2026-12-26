import { useCallback, useEffect, useState } from "react";
import { api, type PayRating, type PayRecordRow, type PayRecords } from "./api";
import { dateText, money, nice } from "./format";
import { Icon } from "./icons";
import { PdfActions } from "./pdf";
import { StatementView, type OnMoney } from "./Parties";
import { Empty, Pager, PullScroll, Spinner, useBack, usePages } from "./ui";

export const PAY_TONE: Record<PayRating, string> = { FAST: "good", GOOD: "good", NEW: "muted", MIXED: "warn", LATE: "bad" };
type Show = "" | "good" | "late" | "new";
const SHOW: [Show, string, PayRating[]][] = [
  ["", "All", []],
  ["good", "Good payers", ["FAST", "GOOD"]],
  ["late", "Late payers", ["MIXED", "LATE"]],
  ["new", "Too early to say", ["NEW"]],
];

/** Parties who buy on credit, best payers first; tap one for its statement. */
export function PayRecordView({ active, onClose, onMoney }: { active: boolean; onClose: () => void; onMoney?: OnMoney }) {
  const [data, setData] = useState<PayRecords | null>(null);
  const [err, setErr] = useState("");
  const [show, setShow] = useState<Show>("");
  const [open, setOpen] = useState<PayRecordRow | null>(null);
  useBack(active && !open, onClose);
  const load = useCallback(async () => {
    setErr("");
    try {
      setData(await api<PayRecords>("/pay-record"));
    } catch (e) {
      setErr((e as { status?: number }).status === 404 ? "This list needs the latest portal update." : (e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const pick = (k: Show) => (data?.rows ?? []).filter((r) => !k || SHOW.find((s) => s[0] === k)![2].includes(r.rating));
  const rows = pick(show);
  const pg = usePages(rows, show);
  return (
    <div className="layer">
      <div className="screen">
        <header className="bar">
          <button type="button" className="icon-btn" aria-label="Back" onClick={onClose}>
            <Icon name="back" size={24} />
          </button>
          <h1>Who pays on time</h1>
        </header>
        <PullScroll onRefresh={load}>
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
          {!data && !err && <Spinner />}
          {data && (
            <>
              <div className="pad top">
                <p className="hint" style={{ marginTop: 0 }}>
                  Parties who bought on credit in the last 12 months. Fast: paid within {data.limits.fast} days. On time: within {data.limits.onTime} days.
                </p>
                <div className="chips scroll-x" role="group" aria-label="Show">
                  {SHOW.map(([k, l]) => (
                    <button key={k} type="button" className={"chip-btn" + (show === k ? " on" : "")} aria-pressed={show === k} onClick={() => setShow(k)}>
                      {l} {pick(k).length}
                    </button>
                  ))}
                </div>
              </div>
              {rows.length === 0 && <Empty title="No party here" text={show ? "Choose another group above." : "Parties show here once they buy on credit."} />}
              <div ref={pg.top} />
              <ul className="list" style={{ marginTop: 12 }}>
                {pg.rows.map((r) => (
                  <li key={r.party.id}>
                    <button type="button" className="list-row" onClick={() => setOpen(r)}>
                      <div className="lr-top">
                        <b>{nice(r.party.name)}</b>
                        <span className={"chip " + PAY_TONE[r.rating]}>{r.label}</span>
                      </div>
                      <div className="lr-bot">
                        <span>{r.text}</span>
                      </div>
                      <div className="lr-bot">
                        <span>
                          Credit {money(r.credit)}
                          {r.lastPaid ? ` · last paid ${dateText(r.lastPaid)}` : ""}
                        </span>
                        <span>{r.owes > 0 ? `owes ${money(r.owes)}` : "nothing due"}</span>
                      </div>
                      {r.overdue > 0 && (
                        <div className="lr-bot">
                          <span className="t-out">
                            Overdue {money(r.overdue)}, oldest {r.overdueDays} days
                          </span>
                        </div>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
              <Pager pg={pg} />
              {rows.length > 0 && (
                <div className="pad" style={{ marginTop: 12 }}>
                  <PdfActions q={{ doc: "report", report: "payrecord", pays: show || undefined }} title="Credit payment record" />
                </div>
              )}
              <p className="hint pad">Good payers paid at least 4 of 5 bills on time and have nothing overdue. A party needs 2 finished bills before it is judged.</p>
            </>
          )}
        </PullScroll>
      </div>
      {open && <StatementView party={open.party} active={active} onClose={() => setOpen(null)} onMoney={onMoney} />}
    </div>
  );
}
