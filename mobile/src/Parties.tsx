import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { api, type Party, type PartyKind, type Statement } from "./api";
import { balanceWords, dateText, money } from "./format";
import { Icon } from "./icons";
import { Empty, PullScroll, Spinner, useBack, useUi } from "./ui";

const WHO = { CUSTOMER: { one: "customer", many: "Customers" }, SUPPLIER: { one: "supplier", many: "Suppliers" } } as const;
const tone = (b: number) => (Math.abs(b) < 0.005 ? "" : b > 0 ? "t-in" : "t-out");

/** Customers or Suppliers: a searchable list with each one's balance; tap one to see the statement. */
export function PartyList({ kind, active, onClose }: { kind: PartyKind; active: boolean; onClose: () => void }) {
  const [rows, setRows] = useState<Party[] | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [dueOnly, setDueOnly] = useState(false);
  const [open, setOpen] = useState<Party | null>(null);
  const seq = useRef(0);
  useBack(active && !open, onClose);

  const load = useCallback(async () => {
    const n = ++seq.current;
    setErr("");
    try {
      const r = await api<{ parties: Party[] }>(`/parties?kind=${kind}&limit=500`);
      if (n === seq.current) setRows(r.parties);
    } catch (e) {
      if (n === seq.current) setErr((e as Error).message);
    }
  }, [kind]);
  useEffect(() => {
    load();
  }, [load]);

  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (rows ?? []).filter((p) => {
      if (dueOnly && Math.abs(p.balance) < 0.005) return false;
      const hay = [p.name, p.town, p.phone].filter(Boolean).join(" ").toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [rows, q, dueOnly]);
  const toReceive = (rows ?? []).reduce((a, p) => a + Math.max(0, p.balance), 0);
  const toPay = (rows ?? []).reduce((a, p) => a + Math.max(0, -p.balance), 0);

  return (
    <div className="layer">
      <div className="screen">
        <header className="bar">
          <button type="button" className="icon-btn" aria-label="Back" onClick={onClose}>
            <Icon name="back" size={24} />
          </button>
          <h1>{WHO[kind].many}</h1>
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
            </div>
          )}
          <div className="pad top">
            <input className="input search" type="search" placeholder={`Search ${WHO[kind].one} name, phone or town`} value={q} onChange={(e) => setQ(e.target.value)} enterKeyHint="search" />
            <div className="chips">
              <button type="button" className={"chip-btn" + (!dueOnly ? " on" : "")} onClick={() => setDueOnly(false)}>
                All
              </button>
              <button type="button" className={"chip-btn" + (dueOnly ? " on" : "")} onClick={() => setDueOnly(true)}>
                With balance
              </button>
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
          {rows && shown.length === 0 && <Empty title={`No ${WHO[kind].one} found`} text={q ? "Check the spelling." : `${WHO[kind].many} are added from a sale, purchase or the portal.`} />}
          <ul className="list" style={{ marginTop: 12 }}>
            {shown.map((p) => (
              <li key={p.id}>
                <button type="button" className="list-row" onClick={() => setOpen(p)}>
                  <div className="lr-top">
                    <b>{p.name}</b>
                    <b className={tone(p.balance)}>{Math.abs(p.balance) < 0.005 ? "" : money(Math.abs(p.balance))}</b>
                  </div>
                  <div className="lr-bot">
                    <span>{[p.town, p.phone].filter(Boolean).join(" · ") || " "}</span>
                    <span>{Math.abs(p.balance) < 0.005 ? "Settled" : p.balance > 0 ? "to receive" : "to pay"}</span>
                  </div>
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

/** One customer's or supplier's statement, in plain In / Out words, with a PDF to share. */
export function StatementView({ party, active, onClose }: { party: Party; active: boolean; onClose: () => void }) {
  const ui = useUi();
  const [s, setS] = useState<Statement | null>(null);
  const [err, setErr] = useState("");
  const [sharing, setSharing] = useState(false);
  useBack(active, onClose);

  const load = useCallback(async () => {
    setErr("");
    try {
      setS(await api<Statement>(`/statement/${party.id}`));
    } catch (e) {
      setErr((e as { status?: number }).status === 404 && !(e as Error).message.includes("customer") ? "Statements need the latest portal update." : (e as Error).message);
    }
  }, [party.id]);
  useEffect(() => {
    load();
  }, [load]);

  const sharePdf = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      const r = await api<{ filename: string; base64: string }>(`/statement/${party.id}/pdf`, { timeoutMs: 60000 });
      const file = await Filesystem.writeFile({ path: r.filename, data: r.base64, directory: Directory.Cache });
      await Share.share({ title: r.filename.replace(/\.pdf$/, ""), text: `Statement: ${party.name}`, files: [file.uri], dialogTitle: "Share statement" });
    } catch (e) {
      const msg = (e as Error).message || "";
      if (!/cancel/i.test(msg)) ui.toast(msg || "Could not share the PDF.", "error");
    } finally {
      setSharing(false);
    }
  };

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
                <div className="wide">
                  <div className="fig-l">Balance now{[s.party.town, s.party.phone].filter(Boolean).length ? " · " + [s.party.town, s.party.phone].filter(Boolean).join(" · ") : ""}</div>
                  <div className={"fig-v big " + tone(s.closing)}>{balanceWords(s.closing)}</div>
                </div>
                <div>
                  <div className="fig-l">Total in</div>
                  <div className="fig-v t-in">{money(s.totalIn)}</div>
                </div>
                <div>
                  <div className="fig-l">Total out</div>
                  <div className="fig-v t-out">{money(s.totalOut)}</div>
                </div>
              </div>
              <div className="legend pad">
                <span>
                  <b className="t-in">In</b> money or goods that came in to the shop
                </span>
                <span>
                  <b className="t-out">Out</b> money or goods that went out from the shop
                </span>
              </div>
              <div className="pad" style={{ marginTop: 10 }}>
                <button type="button" className="btn ghost block" disabled={sharing} onClick={sharePdf}>
                  <Icon name="share" size={18} /> {sharing ? "Making PDF…" : "Share statement PDF"}
                </button>
              </div>
              <div className="cap">
                <span>Entries</span>
                <span>Newest first</span>
              </div>
              {s.rows.length === 0 && <Empty title="No entries yet" />}
              <ul className="list stmt">
                {s.rows.map((r, i) => (
                  <li key={i} className={"list-row static" + (r.cancelled ? " off" : "")}>
                    <div className="lr-top">
                      <span className="lr-mid">{r.text}</span>
                      {r.in > 0 ? <b className="t-in">In {money(r.in)}</b> : r.out > 0 ? <b className="t-out">Out {money(r.out)}</b> : <b />}
                    </div>
                    <div className="lr-bot">
                      <span>
                        {dateText(r.date)} · {r.ref}
                        {r.cancelled ? " · Cancelled" : ""}
                      </span>
                      <span>{balanceWords(r.balance)}</span>
                    </div>
                  </li>
                ))}
                <li className="list-row static">
                  <div className="lr-top">
                    <span className="lr-mid">Opening balance</span>
                    <b className={tone(s.opening)}>{balanceWords(s.opening)}</b>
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
