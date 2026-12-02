import { useEffect, useRef, useState } from "react";
import { api, type Party } from "./api";
import { receivePayText, nice } from "./format";
import { Empty, Sheet, Spinner, useDebounced } from "./ui";
import { AddRow, nameKey, partyFromRec, QuickAddSheet, type QuickRec } from "./quick";
import { recentParties, rememberParty } from "./remember";

export type Kind = "CUSTOMER" | "SUPPLIER";

/** A party's To receive / To pay in words (a party can be both a customer and a supplier). */
export function balanceText(p: Pick<Party, "balance" | "receive" | "pay">) {
  return receivePayText(p);
}

const cache = new Map<string, Party[]>();

/**
 * Field that opens a searchable list of parties (searched on the server by name, mobile or town).
 * Every party can be chosen on a sale, a purchase, a receipt or a payment; `kind` only sets the role
 * a newly added party gets.
 */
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
    const k = dq.toLowerCase();
    const hit = cache.get(k);
    if (hit) setRows(hit);
    else setRows(null);
    const n = ++seq.current;
    setErr("");
    api<{ parties: Party[] }>(`/parties?q=${encodeURIComponent(dq)}`)
      .then((r) => {
        cache.set(k, r.parties);
        if (n === seq.current) setRows(r.parties);
      })
      .catch((e) => n === seq.current && !hit && setErr(e.message));
  }, [open, dq]);

  const pick = (p: Party | null) => {
    if (p) rememberParty(p);
    onChange(p);
    setOpen(false);
    setQ("");
  };
  const who = "party";
  const exact = !!rows?.some((p) => nameKey(p.name) === nameKey(q));
  // before typing: the last parties chosen on top (with today's balance once the list has loaded)
  const recent = !q.trim() && open ? recentParties().map((p) => rows?.find((x) => x.id === p.id) ?? p) : [];
  const recentIds = new Set(recent.map((p) => p.id));
  const row = (p: Party) => (
    <button type="button" key={p.id} className={"pick-row" + (value?.id === p.id ? " sel" : "")} onClick={() => (rows?.some((x) => x.id === p.id) ? pick(p) : pickFresh(p))}>
      <b>{nice(p.name)}</b>
      <small>
        {[p.town, p.phone].filter(Boolean).join(" · ")}
        {(p.town || p.phone) && " · "}
        {balanceText(p)}
      </small>
    </button>
  );
  /** A recent party that isn't in the loaded list: get today's balance first, so "Full due" is right. */
  const pickFresh = async (p: Party) => {
    const fresh = await api<{ parties: Party[] }>(`/parties?q=${encodeURIComponent(p.name)}`)
      .then((x) => x.parties.find((y) => y.id === p.id) ?? null)
      .catch(() => null);
    pick(fresh ?? p);
  };
  /** After "+ Add": select the new one (or the existing one the user chose), then close the list. */
  const added = async (r: QuickRec) => {
    setAdding(null);
    cache.clear();
    let p = r.balance !== undefined ? partyFromRec(r) : null;
    if (!p) {
      // picked an existing name from "similar names": fetch it for its balance
      p = await api<{ parties: Party[] }>(`/parties?q=${encodeURIComponent(r.name)}`)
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
            <small className={Math.abs(value.balance) >= 0.005 ? "bad" : ""}>{balanceText(value)}</small>
          </span>
        ) : (
          <span className="placeholder">{none ? `${none.label} (tap to choose)` : `Choose ${who}`}</span>
        )}
        <span className="chev">▾</span>
      </button>
      <Sheet open={open} title={`Choose ${who}`} onClose={() => setOpen(false)}>
        <input className="input search" type="search" placeholder="Search party name, mobile or town" value={q} onChange={(e) => setQ(e.target.value)} autoFocus enterKeyHint="search" />
        <div className="pick-list">
          <AddRow text={q} exact={exact} what={who} onClick={() => setAdding(exact ? "" : q)} />
          {none && (
            <button type="button" className={"pick-row" + (!value ? " sel" : "")} onClick={() => pick(null)}>
              <b>{none.label}</b>
              <small>{none.hint}</small>
            </button>
          )}
          {recent.length > 0 && (
            <>
              <div className="pick-cap">Recent</div>
              {recent.map(row)}
              <div className="pick-cap">All parties</div>
            </>
          )}
          {err && <div className="error-box">{err}</div>}
          {!rows && !err && <Spinner />}
          {rows && rows.length === 0 && <Empty title={`No ${who} found`} text={dq ? `Check the spelling, or tap “+ Add New Party” above.` : `Tap “+ Add New Party” above.`} />}
          {rows?.filter((p) => !recentIds.has(p.id)).map(row)}
        </div>
      </Sheet>
      <QuickAddSheet kind={kind === "CUSTOMER" ? "customer" : "supplier"} open={adding !== null} name={adding ?? ""} onClose={() => setAdding(null)} onDone={added} />
    </>
  );
}
