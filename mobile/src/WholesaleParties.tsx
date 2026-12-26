import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { dateText, money, nice } from "./format";
import { Icon } from "./icons";
import { PdfActions } from "./pdf";
import { Empty, Page, Spinner } from "./ui";
import { DetailSheet } from "./VoucherTab";

export type PayWay = "cash" | "bank" | "credit";
export const WAYS: [PayWay, string][] = [
  ["cash", "Cash"],
  ["bank", "Bank / UPI"],
  ["credit", "Credit"],
];
type Bill = { id: number | null; number: string; date: string; isReturn: boolean; billed: number; cash: number; bank: number; credit: number };
type Row = { id: number | null; name: string; cash: number; bank: number; credit: number; bills: Bill[] };
type Answer = { from: string; to: string; parties: Row[] };

const some = (n: number) => Math.abs(n) >= 0.005;

/** Who bought wholesale in cash, in bank / UPI or on credit in a period; tap a party for its bills. */
export function WholesaleParties({ way: start, from, to, onClose }: { way: PayWay | null; from: string; to: string; onClose: () => void }) {
  const [way, setWay] = useState<PayWay>("cash");
  const [data, setData] = useState<Answer | null>(null);
  const [err, setErr] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const [bill, setBill] = useState<number | null>(null);
  const open = start !== null;
  useEffect(() => {
    if (start) setWay(start);
    setOpenId(null);
  }, [start]);

  const load = useCallback(async () => {
    setErr("");
    setData(null);
    try {
      setData(await api<Answer>(`/wholesale-parties?from=${from}&to=${to}`, { timeoutMs: 40000 }));
    } catch (e) {
      setErr((e as { status?: number }).status === 404 ? "This list needs the latest portal update." : (e as Error).message);
    }
  }, [from, to]);
  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const rows = useMemo(() => (data?.parties ?? []).filter((p) => some(p[way]) || p.bills.some((b) => some(b[way]))).sort((a, b) => b[way] - a[way]), [data, way]);
  const total = rows.reduce((a, p) => a + p[way], 0);
  const label = WAYS.find(([k]) => k === way)![1];
  const period = from === to ? dateText(from) : `${dateText(from)} to ${dateText(to)}`;
  return (
    <>
      <Page open={open} title="Wholesale parties" sub={period} onClose={onClose}>
        <div className="pad top">
          <div className="seg fit" role="group" aria-label="Sold in">
            {WAYS.map(([k, l]) => (
              <button
                key={k}
                type="button"
                className={way === k ? "on" : ""}
                aria-pressed={way === k}
                onClick={() => {
                  setWay(k);
                  setOpenId(null);
                }}
              >
                {l}
              </button>
            ))}
          </div>
        </div>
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
        {!data && !err && <Spinner />}
        {data && (
          <>
            <div className="wp-total">
              <span>
                {label} · {rows.length} {rows.length === 1 ? "party" : "parties"}
              </span>
              <b className={way === "credit" && total > 0 ? "t-out" : ""}>{money(total)}</b>
            </div>
            {!rows.length && <Empty title={way === "credit" ? "No wholesale on credit" : `No wholesale in ${way === "cash" ? "cash" : "bank / UPI"}`} text="Nothing was sold this way in this period." />}
            <ul className="wp-list">
              {rows.map((p) => {
                const key = p.id ?? 0;
                const bills = p.bills.filter((b) => some(b[way]));
                const on = openId === key;
                return (
                  <li key={key}>
                    <button type="button" className="wp-party" aria-expanded={on} onClick={() => setOpenId(on ? null : key)}>
                      <span>
                        <b>{p.id === null ? p.name : nice(p.name)}</b>
                        <small>
                          {bills.length} {p.id === null ? (bills.length === 1 ? "entry" : "entries") : bills.length === 1 ? "bill" : "bills"}
                          {total > 0 && p[way] > 0 ? ` · ${Math.round((p[way] / total) * 100)}%` : ""}
                        </small>
                      </span>
                      <b className="wp-amt">{money(p[way])}</b>
                      <i className={"wp-arrow" + (on ? " on" : "")}>
                        <Icon name="chevron" size={18} />
                      </i>
                    </button>
                    {on && (
                      <ul className="wp-bills">
                        {bills.map((b, i) => {
                          const body = (
                            <>
                              <span>
                                <b className={b.id ? "wp-link" : ""}>{b.number}</b>
                                <small>
                                  {dateText(b.date)}
                                  {b.isReturn ? " · Return" : ""}
                                  {some(b.billed - b[way]) ? ` · Bill ${money(b.billed)}` : ""}
                                </small>
                              </span>
                              <b className="wp-amt">{money(b[way])}</b>
                            </>
                          );
                          return (
                            <li key={b.id ?? `d${i}`}>
                              {b.id ? (
                                <button type="button" onClick={() => setBill(b.id)}>
                                  {body}
                                </button>
                              ) : (
                                <div>{body}</div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
            {rows.length > 0 && (
              <div className="pad" style={{ marginTop: 14 }}>
                <PdfActions q={{ doc: "report", report: "wholesalepay", pay: way, from, to }} title={`Wholesale ${label} parties, ${period}`} />
              </div>
            )}
            <div className="foot-note">{way === "credit" ? "Credit is what was not paid with the sale. It stays here after the party pays; what they owe now is in Parties." : "Only money taken with the sale itself. Money received later is in Payments."}</div>
          </>
        )}
      </Page>
      <DetailSheet path="/sales" id={bill} sale editor={false} onClose={() => setBill(null)} />
    </>
  );
}
