import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { api, type LedgerKind, type Party, type Statement } from "./api";
import { dateText, drCr, money, netWords, receivePayText } from "./format";
import { Icon } from "./icons";
import { Empty, PullScroll, Spinner, useBack, useUi } from "./ui";

const tone = (b: number) => (Math.abs(b) < 0.005 ? "" : b > 0 ? "t-in" : "t-out");
const ROLE = { CUSTOMER: "Customer", SUPPLIER: "Supplier", BOTH: "Customer & supplier" } as const;
const SHOW = [
  ["", "All"],
  ["CUSTOMER", "Customers"],
  ["SUPPLIER", "Suppliers"],
  ["BOTH", "Both"],
  ["receivable", "To receive"],
  ["payable", "To pay"],
] as const;
type Show = (typeof SHOW)[number][0];
const rec = (p: Party) => p.receive ?? Math.max(0, p.balance);
const pay = (p: Party) => p.pay ?? Math.max(0, -p.balance);

/** Parties: customers and suppliers in one list, with To receive and To pay; tap one for its statement. */
export function PartyList({ active, onClose }: { active: boolean; onClose: () => void }) {
  const [rows, setRows] = useState<Party[] | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [show, setShow] = useState<Show>("");
  const [open, setOpen] = useState<Party | null>(null);
  const seq = useRef(0);
  useBack(active && !open, onClose);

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
      return words.every((w) => hay.includes(w));
    });
  }, [rows, q, show]);
  const toReceive = (rows ?? []).reduce((a, p) => a + rec(p), 0);
  const toPay = (rows ?? []).reduce((a, p) => a + pay(p), 0);

  return (
    <div className="layer">
      <div className="screen">
        <header className="bar">
          <button type="button" className="icon-btn" aria-label="Back" onClick={onClose}>
            <Icon name="back" size={24} />
          </button>
          <h1>Parties</h1>
          <button type="button" className="icon-btn" aria-label="Refresh" onClick={load}>
            <Icon name="refresh" size={21} />
          </button>
        </header>
        <PullScroll onRefresh={load}>
          {rows && (
            <div className="panel figs" style={{ marginTop: 14 }}>
              <div>
                <div className="fig-l">To receive</div>
                <div className="fig-v t-in">{money(toReceive)}</div>
              </div>
              <div>
                <div className="fig-l">To pay</div>
                <div className="fig-v t-out">{money(toPay)}</div>
              </div>
              <div className="wide">
                <div className="fig-l">Net position</div>
                <div className={"fig-v " + tone(toReceive - toPay)}>{netWords(toReceive - toPay)}</div>
              </div>
            </div>
          )}
          <div className="pad top">
            <input className="input search" type="search" placeholder="Search party name, mobile or town" value={q} onChange={(e) => setQ(e.target.value)} enterKeyHint="search" />
            <div className="chips">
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
          <ul className="list" style={{ marginTop: 12 }}>
            {shown.map((p) => (
              <li key={p.id}>
                <button type="button" className="list-row" onClick={() => setOpen(p)}>
                  <div className="lr-top">
                    <b>{p.name}</b>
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
        </PullScroll>
      </div>
      {open && <StatementView party={open} active={active} onClose={() => setOpen(null)} />}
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

/** One party's combined statement: To receive, To pay, totals, and every entry with Debit / Credit; PDF to share. */
export function StatementView({ party, active, onClose }: { party: Party; active: boolean; onClose: () => void }) {
  const ui = useUi();
  const [s, setS] = useState<Statement | null>(null);
  const [err, setErr] = useState("");
  const [kind, setKind] = useState<LedgerKind | "">("");
  const [sharing, setSharing] = useState(false);
  useBack(active, onClose);

  const load = useCallback(async () => {
    setErr("");
    try {
      setS(await api<Statement>(`/statement/${party.id}${kind ? `?kind=${kind}` : ""}`));
    } catch (e) {
      setErr((e as { status?: number }).status === 404 && !(e as Error).message.includes("party") ? "Statements need the latest portal update." : (e as Error).message);
    }
  }, [party.id, kind]);
  useEffect(() => {
    load();
  }, [load]);

  const sharePdf = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      const r = await api<{ filename: string; base64: string }>(`/statement/${party.id}/pdf${kind ? `?kind=${kind}` : ""}`, { timeoutMs: 60000 });
      const file = await Filesystem.writeFile({ path: r.filename, data: r.base64, directory: Directory.Cache });
      await Share.share({ title: r.filename.replace(/\.pdf$/, ""), text: `Statement: ${party.name}`, files: [file.uri], dialogTitle: "Share statement" });
    } catch (e) {
      const msg = (e as Error).message || "";
      if (!/cancel/i.test(msg)) ui.toast(msg || "Could not share the PDF.", "error");
    } finally {
      setSharing(false);
    }
  };

  const receive = s?.receive ?? Math.max(0, s?.closing ?? 0);
  const payV = s?.pay ?? Math.max(0, -(s?.closing ?? 0));
  return (
    <div className="layer">
      <div className="screen">
        <header className="bar">
          <button type="button" className="icon-btn" aria-label="Back" onClick={onClose}>
            <Icon name="back" size={24} />
          </button>
          <h1 className="ellipsis">{party.name}</h1>
          <button type="button" className="icon-btn" aria-label="Share statement PDF" disabled={!s || sharing} onClick={sharePdf}>
            <Icon name="share" size={21} />
          </button>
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
              <div className="panel figs" style={{ marginTop: 14 }}>
                <div>
                  <div className="fig-l">To receive · they owe us</div>
                  <div className="fig-v big t-in">{money(receive)}</div>
                </div>
                <div>
                  <div className="fig-l">To pay · we owe them</div>
                  <div className="fig-v big t-out">{money(payV)}</div>
                </div>
                <div className="wide">
                  <div className={"fig-v " + tone(s.closing)}>{netWords(s.closing)}</div>
                  <div className="fig-s">{[s.party.type && ROLE[s.party.type], s.party.contactPerson, s.party.phone, s.party.town].filter(Boolean).join(" · ")}</div>
                </div>
                {s.totals && (
                  <>
                    <div>
                      <div className="fig-l">Total sales</div>
                      <div className="fig-v">{money(s.totals.sales)}</div>
                    </div>
                    <div>
                      <div className="fig-l">Total purchases</div>
                      <div className="fig-v">{money(s.totals.purchases)}</div>
                    </div>
                    <div>
                      <div className="fig-l">Total received</div>
                      <div className="fig-v t-in">{money(s.totals.received)}</div>
                    </div>
                    <div>
                      <div className="fig-l">Total paid</div>
                      <div className="fig-v t-out">{money(s.totals.paid)}</div>
                    </div>
                  </>
                )}
              </div>
              <div className="pad" style={{ marginTop: 10 }}>
                <button type="button" className="btn ghost block" disabled={sharing} onClick={sharePdf}>
                  <Icon name="share" size={18} /> {sharing ? "Making PDF…" : "Share statement PDF"}
                </button>
              </div>
              <div className="pad top">
                <div className="chips">
                  {KINDS.map(([k, l]) => (
                    <button key={k} type="button" className={"chip-btn" + (kind === k ? " on" : "")} onClick={() => setKind(k)}>
                      {l}
                    </button>
                  ))}
                </div>
              </div>
              <div className="legend pad">
                <span>
                  <b className="t-out">Dr</b> debit: goods sold or money paid to them (Out)
                </span>
                <span>
                  <b className="t-in">Cr</b> credit: money received or goods bought from them (In)
                </span>
              </div>
              <div className="cap">
                <span>Entries</span>
                <span>Newest first</span>
              </div>
              {s.rows.length === 0 && <Empty title={kind ? "No entries of this type" : "No entries yet"} />}
              <ul className="list stmt">
                {s.rows.map((r, i) => (
                  <li key={i} className={"list-row static" + (r.cancelled ? " off" : "")}>
                    <div className="lr-top">
                      <span className="lr-mid">{r.text}</span>
                      <span style={{ textAlign: "right" }}>
                        {r.out > 0 && <b className="t-out" style={{ display: "block" }}>Dr {money(r.out)}</b>}
                        {r.in > 0 && <b className="t-in" style={{ display: "block" }}>Cr {money(r.in)}</b>}
                      </span>
                    </div>
                    <div className="lr-bot">
                      <span>
                        {dateText(r.date)} · {r.ref}
                        {r.kind ? ` · ${KIND_LABEL[r.kind]}` : ""}
                        {r.cancelled ? " · Cancelled" : ""}
                      </span>
                      <span>{drCr(r.balance)}</span>
                    </div>
                  </li>
                ))}
                <li className="list-row static">
                  <div className="lr-top">
                    <span className="lr-mid">Opening balance</span>
                    <b className={tone(s.opening)}>{drCr(s.opening)}</b>
                  </div>
                </li>
              </ul>
            </>
          )}
        </PullScroll>
      </div>
    </div>
  );
}
