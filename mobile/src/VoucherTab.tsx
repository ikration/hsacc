import { useCallback, useEffect, useRef, useState } from "react";
import { api, canEdit, dayEndKind, type Detail, type Me, type Row, type Saved } from "./api";
import { dateText, money, moneyShort, qtyText } from "./format";
import { hasDraft, VoucherForm } from "./VoucherForm";
import { DayEndForm } from "./DayEndForm";
import { WholesaleDayEndForm } from "./WholesaleDayEndForm";
import { PdfActions } from "./pdf";
import { Empty, PullScroll, Sheet, Spinner, StatusChip, useDebounced, useUi } from "./ui";
import { Icon } from "./icons";

/** Sales or Purchase tab: recent entries with search, and the New Sale / New Purchase form. */
export function VoucherTab({ mode, me, active, openSignal = 0, dayEndSignal = 0, wholesaleDayEndSignal = 0 }: { mode: "sale" | "purchase"; me: Me; active: boolean; openSignal?: number; dayEndSignal?: number; wholesaleDayEndSignal?: number }) {
  const ui = useUi();
  const sale = mode === "sale";
  const editor = canEdit(me);
  const path = sale ? "/sales" : "/purchases";
  const [view, setView] = useState<"list" | "form" | "dayend" | "wdayend">("list");
  const [formKey, setFormKey] = useState(0);
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim(), 300);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [err, setErr] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const [draft, setDraft] = useState(() => hasDraft(mode));
  const seq = useRef(0);
  const loaded = useRef(false);

  const load = useCallback(async () => {
    const n = ++seq.current;
    setErr("");
    try {
      const r = await api<{ rows: Row[]; more: boolean }>(`${path}?q=${encodeURIComponent(dq)}`);
      if (n !== seq.current) return;
      setRows(r.rows);
      setMore(r.more);
    } catch (e) {
      if (n === seq.current) setErr((e as Error).message);
    }
  }, [path, dq]);

  // Load when the tab is first shown and when the search changes; not on every tab switch.
  useEffect(() => {
    if (!active && !loaded.current) return;
    loaded.current = true;
    load();
  }, [load, active]);

  const loadMore = async () => {
    if (!rows?.length || loadingMore) return;
    setLoadingMore(true);
    try {
      const r = await api<{ rows: Row[]; more: boolean }>(`${path}?q=${encodeURIComponent(dq)}&before=${rows[rows.length - 1].id}`);
      setRows([...rows, ...r.rows]);
      setMore(r.more);
    } catch (e) {
      ui.toast((e as Error).message, "error");
    } finally {
      setLoadingMore(false);
    }
  };

  const done = async (saved: Saved | null) => {
    setView("list");
    setDraft(hasDraft(mode));
    if (!saved) return;
    load();
    const again = await ui.confirm({
      title: sale ? `Invoice ${saved.number} saved` : `Purchase ${saved.number} saved`,
      text: `Total ${money(saved.amount)} · ${sale ? "Received" : "Paid"} ${money(saved.paid)}${saved.amount - saved.paid > 0.001 ? ` · Outstanding ${money(saved.amount - saved.paid)}` : ""}`,
      ok: sale ? "New sale" : "New purchase",
      cancel: "Done",
    });
    if (again) openForm();
  };
  const openForm = () => {
    setFormKey((k) => k + 1);
    setView("form");
  };

  // "Sale" / "Purchase" on Home opens the form straight away
  const lastSignal = useRef(openSignal);
  useEffect(() => {
    if (openSignal === lastSignal.current) return;
    lastSignal.current = openSignal;
    if (view !== "form" && editor) openForm();
    // openForm only bumps the form key; it never changes between renders in a way that matters here
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSignal]);

  // "Day total" on Home opens the day-end form straight away
  const lastDay = useRef(dayEndSignal);
  useEffect(() => {
    if (dayEndSignal === lastDay.current) return;
    lastDay.current = dayEndSignal;
    if (view === "list" && editor) setView("dayend");
  }, [dayEndSignal, view, editor]);
  const lastWDay = useRef(wholesaleDayEndSignal);
  useEffect(() => {
    if (wholesaleDayEndSignal === lastWDay.current) return;
    lastWDay.current = wholesaleDayEndSignal;
    if (view === "list" && editor) setView("wdayend");
  }, [wholesaleDayEndSignal, view, editor]);

  if (view === "wdayend")
    return (
      <WholesaleDayEndForm
        me={me}
        active={active}
        saved={(rows ?? []).filter((r) => dayEndKind(r.note) === "WHOLESALE" && r.status !== "Cancelled").map((r) => ({ date: r.date, number: r.number, amount: r.amount }))}
        onDone={(s) => {
          setView("list");
          if (s) load();
        }}
      />
    );
  if (view === "form") return <VoucherForm key={formKey} mode={mode} me={me} active={active} onDone={done} />;
  if (view === "dayend")
    return (
      <DayEndForm
        me={me}
        active={active}
        saved={(rows ?? []).filter((r) => dayEndKind(r.note) === "RETAIL" && r.status !== "Cancelled").map((r) => ({ date: r.date, number: r.number, amount: r.amount }))}
        onDone={(s) => {
          setView("list");
          if (s) load();
        }}
      />
    );

  return (
    <div className="screen">
      <header className="bar">
        <h1>{sale ? "Sales" : "Purchases"}</h1>
        <button type="button" className="icon-btn" aria-label="Refresh" onClick={() => { setRows(null); load(); }}>
          <Icon name="refresh" size={21} />
        </button>
      </header>
      <PullScroll onRefresh={load}>
        <div className="pad top">
          {editor && (
            <button type="button" className="btn primary big block" onClick={openForm}>
              {!draft && <Icon name="plus" size={22} stroke={2.2} />}
              {draft ? (sale ? "Continue unsaved sale" : "Continue unsaved purchase") : sale ? "New sale" : "New purchase"}
            </button>
          )}
          {sale && editor && (
            <div className="dayend-pair">
              <button type="button" className="btn big block dayend" onClick={() => setView("dayend")}>
                <Icon name="calendar" size={21} /> Retail day-end
                <small>Day's counter sales</small>
              </button>
              <button type="button" className="btn big block dayend" onClick={() => setView("wdayend")}>
                <Icon name="calendar" size={21} /> Wholesale day-end
                <small>Day's wholesale sales</small>
              </button>
            </div>
          )}
          {!editor && <div className="hint">View-only login: you can open entries and download their PDFs.</div>}
          <input className="input search" type="search" placeholder={sale ? "Search invoice, party" : "Search purchase, party, bill"} value={q} onChange={(e) => setQ(e.target.value)} enterKeyHint="search" />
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
        {!rows && !err && <Spinner />}
        {rows && rows.length === 0 && <Empty title={dq ? "Nothing found" : sale ? "No sales yet" : "No purchases yet"} text={dq ? "Try another name or number." : `Tap “${sale ? "New sale" : "New purchase"}” to add the first one.`} />}
        <ul className="list">
          {rows?.map((r) => (
            <li key={r.id}>
              <button type="button" className="list-row" onClick={() => setOpenId(r.id)}>
                <div className="lr-top">
                  {sale && dayEndKind(r.note) ? (
                    <b className="lr-mid">
                      <span className="tag-day">
                        <Icon name="calendar" size={13} stroke={2.2} /> Day total
                      </span>{" "}
                      {dayEndKind(r.note) === "WHOLESALE" ? "Wholesale, all parties" : "Retail counter sales"}
                    </b>
                  ) : (
                    <b className="lr-mid">{r.party ?? (sale ? "Walk-in customer" : "No party")}</b>
                  )}
                  <b className={sale ? "t-sale" : "t-purchase"}>{money(r.amount)}</b>
                </div>
                <div className="lr-bot">
                  <span>
                    {r.number} · {dateText(r.date)}
                    {sale && r.channel ? ` · ${r.channel === "WHOLESALE" ? "Wholesale" : "Retail"}` : ""}
                    {!sale && r.billNo ? ` · Bill ${r.billNo}` : ""}
                  </span>
                  <StatusChip status={r.status} />
                </div>
              </button>
            </li>
          ))}
        </ul>
        {more && (
          <div className="pad">
            <button type="button" className="btn ghost block" disabled={loadingMore} onClick={loadMore}>
              {loadingMore ? "Loading…" : "Show older"}
            </button>
          </div>
        )}
      </PullScroll>
      <DetailSheet path={path} id={openId} sale={sale} editor={editor} onClose={() => setOpenId(null)} />
    </div>
  );
}

function DetailSheet({ path, id, sale, editor, onClose }: { path: string; id: number | null; sale: boolean; editor: boolean; onClose: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!id) return;
    setD(null);
    setErr("");
    api<Detail>(`${path}/${id}`).then(setD, (e) => setErr(e.message));
  }, [path, id]);
  return (
    <Sheet open={!!id} title={d ? `${sale ? "Invoice" : "Purchase"} ${d.number}` : sale ? "Invoice" : "Purchase"} onClose={onClose}>
      {err && <div className="error-box">{err}</div>}
      {!d && !err && <Spinner />}
      {d && (
        <div className="detail">
          {d.dayEnd && (
            <div className="dayend-card">
              <div className="de-top">
                <span>
                  <Icon name="calendar" size={16} stroke={2.2} /> {d.dayEndKind === "WHOLESALE" ? "Wholesale day-end total" : "Retail day-end total"}
                </span>
                <b>{dateText(d.date)}</b>
              </div>
              <div className="de-figs">
                <div>
                  <small>Day's sales</small>
                  <b>{moneyShort(d.amount)}</b>
                </div>
                <div className="m">
                  <small>Margin{d.marginPct != null ? ` · ${d.marginPct}%` : ""}</small>
                  <b>{d.profit != null ? moneyShort(d.profit) : d.costPending ? "Cost pending" : "Needs portal update"}</b>
                </div>
              </div>
              <div className="de-group">
                {d.lines[0]?.group ? `Group ${d.lines[0].group}` : ""}
                {d.cost != null ? `${d.lines[0]?.group ? " · " : ""}Cost ${moneyShort(d.cost)}` : ""}
                {d.dayEndNotes ? ` · ${d.dayEndNotes}` : ""}
              </div>
            </div>
          )}
          {!d.dayEnd && (
            <div className="kv">
              <span>Date</span>
              <b>{dateText(d.date)}</b>
            </div>
          )}
          {!d.dayEnd && (
            <div className="kv">
              <span>Party</span>
              <b>{d.party?.name ?? (sale ? "Walk-in customer" : "No party")}</b>
            </div>
          )}
          {d.party?.phone && (
            <div className="kv">
              <span>Mobile</span>
              <b>{d.party.phone}</b>
            </div>
          )}
          {sale && d.channel && !d.dayEnd && (
            <div className="kv">
              <span>Sale type</span>
              <b>{d.channel === "WHOLESALE" ? "Wholesale" : "Retail"}</b>
            </div>
          )}
          {d.billNo && (
            <div className="kv">
              <span>Supplier invoice</span>
              <b>{d.billNo}</b>
            </div>
          )}
          {d.note && !d.dayEnd && (
            <div className="kv">
              <span>Remarks</span>
              <b>{d.note}</b>
            </div>
          )}
          {!d.dayEnd && (
          <table className="items">
            <thead>
              <tr>
                <th>Item</th>
                <th>Qty</th>
                <th>Price</th>
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l, i) => (
                <tr key={i}>
                  <td>
                    {l.name}
                    <small>
                      {l.group}
                      {sale && l.cost === null ? " · cost pending" : ""}
                    </small>
                  </td>
                  <td>{l.qty != null ? `${qtyText(l.qty)} ${l.unit}` : ""}</td>
                  <td>{l.rate != null ? money(l.rate) : ""}</td>
                  <td>{money(l.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          )}
          <div className="summary">
            {d.discount > 0 && (
              <div>
                <span>Subtotal</span>
                <b>{money(d.subtotal)}</b>
              </div>
            )}
            {d.discount > 0 && (
              <div>
                <span>Discount</span>
                <b>− {money(d.discount)}</b>
              </div>
            )}
            <div className="grand">
              <span>Total</span>
              <b>{money(d.amount)}</b>
            </div>
            <div>
              <span>{sale ? "Received" : "Paid"}</span>
              <b>{money(d.paid)}</b>
            </div>
            {d.payments.map((p, i) => (
              <div key={i} className="sub">
                <span>{p.account}</span>
                <span>{money(p.amount)}</span>
              </div>
            ))}
            <div className={"grand " + (d.outstanding > 0.001 ? "bad" : "")}>
              <span>{d.dayEndKind === "WHOLESALE" ? "Not received with it" : "Outstanding"}</span>
              <b>{money(d.outstanding)}</b>
            </div>
            <div className="kv">
              <span>Status</span>
              <StatusChip status={d.status} />
            </div>
          </div>
          {sale && !d.dayEnd && (d.profit != null || d.costPending) && (
            <div className="profit-strip">
              <div className={d.costPending ? "pending" : ""}>
                <small>Cost</small>
                <b>{d.cost != null ? moneyShort(d.cost) : "Pending"}</b>
              </div>
              <div>
                <small>Profit</small>
                <b className={d.profit != null && d.profit < 0 ? "neg" : ""}>{d.profit != null ? moneyShort(d.profit) : "—"}</b>
              </div>
              <div>
                <small>Margin</small>
                <b className={d.profit != null && d.profit < 0 ? "neg" : ""}>{d.marginPct != null ? `${d.marginPct}%` : "—"}</b>
              </div>
            </div>
          )}
          {sale && !d.dayEnd && d.costPending && (
            <p className="hint" style={{ marginTop: 8 }}>
              Cost pending on {money(d.pendingSales ?? 0)}{d.profit != null ? ": profit is for the items with cost only" : ""}. Add the cost by editing the sale in the web portal.
            </p>
          )}
          <PdfActions q={{ doc: "voucher", id: d.id }} title={`${sale ? "Invoice" : "Purchase"} ${d.number}`} />
          <p className="hint">{editor ? "To edit or cancel this entry, use the web portal." : "View-only login: entries can't be changed."}</p>
        </div>
      )}
    </Sheet>
  );
}
