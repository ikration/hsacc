import { useEffect, useRef, useState } from "react";
import { api, type Party } from "./api";
import { money } from "./format";
import { Empty, Sheet, Spinner, useDebounced } from "./ui";
import { AddRow, nameKey, partyFromRec, QuickAddSheet, type QuickRec } from "./quick";

export type Kind = "CUSTOMER" | "SUPPLIER";

export function balanceText(kind: Kind, b: number) {
  if (Math.abs(b) < 0.005) return "No balance";
  if (kind === "CUSTOMER") return b > 0 ? `Owes ${money(b)}` : `Advance ${money(-b)}`;
  return b < 0 ? `We owe ${money(-b)}` : `Advance paid ${money(b)}`;
}

const cache = new Map<string, Party[]>();

/** Field that opens a searchable list of customers or suppliers (searched on the server). */
export function PartyPicker({ kind, value, onChange, none, label }: { kind: Kind; value: Party | null; onChange: (p: Party | null) => void; none?: { label: string; hint: string }; label: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim(), 250);
  const [rows, setRows] = useState<Party[] | null>(null);
  const [err, setErr] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (!open) return;
    const k = kind + "|" + dq.toLowerCase();
    const hit = cache.get(k);
    if (hit) setRows(hit);
    else setRows(null);
    const n = ++seq.current;
    setErr("");
    api<{ parties: Party[] }>(`/parties?kind=${kind}&q=${encodeURIComponent(dq)}`)
      .then((r) => {
        cache.set(k, r.parties);
        if (n === seq.current) setRows(r.parties);
      })
      .catch((e) => n === seq.current && !hit && setErr(e.message));
  }, [open, dq, kind]);

  const pick = (p: Party | null) => {
    onChange(p);
    setOpen(false);
    setQ("");
  };
  const who = kind === "CUSTOMER" ? "customer" : "supplier";
  const exact = !!rows?.some((p) => nameKey(p.name) === nameKey(q));
  /** After "+ Add": select the new one (or the existing one the user chose), then close the list. */
  const added = async (r: QuickRec) => {
    setAdding(null);
    cache.clear();
    let p = r.balance !== undefined ? partyFromRec(r) : null;
    if (!p) {
      // picked an existing name from "similar names": fetch it for its balance
      p = await api<{ parties: Party[] }>(`/parties?kind=${kind}&q=${encodeURIComponent(r.name)}`)
        .then((x) => x.parties.find((y) => y.id === r.id) ?? null)
        .catch(() => null);
      p ??= partyFromRec(r);
    }
    pick(p);
  };

  return (
    <>
      <button type="button" className="input picker" aria-label={label} onClick={() => setOpen(true)}>
        {value ? (
          <span className="picker-val">
            <b>{value.name}</b>
            <small className={kind === "CUSTOMER" ? (value.balance > 0 ? "bad" : "") : value.balance < 0 ? "bad" : ""}>{balanceText(kind, value.balance)}</small>
          </span>
        ) : (
          <span className="placeholder">{none ? `${none.label} (tap to choose)` : `Choose ${who}`}</span>
        )}
        <span className="chev">▾</span>
      </button>
      <Sheet open={open} title={`Choose ${who}`} onClose={() => setOpen(false)}>
        <input className="input search" type="search" placeholder={`Search ${who} name, phone or town`} value={q} onChange={(e) => setQ(e.target.value)} autoFocus enterKeyHint="search" />
        <div className="pick-list">
          {none && (
            <button type="button" className={"pick-row" + (!value ? " sel" : "")} onClick={() => pick(null)}>
              <b>{none.label}</b>
              <small>{none.hint}</small>
            </button>
          )}
          {err && <div className="error-box">{err}</div>}
          {!rows && !err && <Spinner />}
          {rows && rows.length === 0 && <Empty title={`No ${who} found`} text={dq ? `Check the spelling, or add “${q.trim()}” below.` : `Tap below to add a ${who}.`} />}
          {rows?.map((p) => (
            <button type="button" key={p.id} className={"pick-row" + (value?.id === p.id ? " sel" : "")} onClick={() => pick(p)}>
              <b>{p.name}</b>
              <small>
                {[p.town, p.phone].filter(Boolean).join(" · ")}
                {(p.town || p.phone) && " · "}
                {balanceText(kind, p.balance)}
              </small>
            </button>
          ))}
          {rows && !exact && <AddRow text={q} what={who} onClick={() => setAdding(q)} />}
        </div>
      </Sheet>
      <QuickAddSheet kind={kind === "CUSTOMER" ? "customer" : "supplier"} open={adding !== null} name={adding ?? ""} onClose={() => setAdding(null)} onDone={added} />
    </>
  );
}
