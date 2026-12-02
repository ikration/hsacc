import { useCallback, useEffect, useRef, useState } from "react";
import { api, canEdit, dayEndKind, type Detail, type Me, type Party, type Row, type Saved } from "./api";
import { dateText, money, moneyShort, qtyText } from "./format";
import { hasDraft, repeatable, startRepeat, VoucherForm } from "./VoucherForm";
import { DayEndForm } from "./DayEndForm";
import { ReturnForm } from "./ReturnForm";
import { WholesaleDayEndForm } from "./WholesaleDayEndForm";
import { PdfActions } from "./pdf";
import { Empty, Fold, Pager, PullScroll, Sheet, Spinner, StatusChip, useDebounced, usePages, useUi } from "./ui";
import { Icon } from "./icons";

/** Sales or Purchase tab: recent entries with search, and the New Sale / New Purchase form. */
export function VoucherTab({ mode, me, active }: { mode: "sale" | "purchase"; me: Me; active: boolean }) {
  const ui = useUi();
  const sale = mode === "sale";
  const editor = canEdit(me);
  const path = sale ? "/sales" : "/purchases";
  const [view, setView] = useState<"list" | "form" | "dayend" | "wdayend" | "return">("list");
  // the sale / purchase a return is made from (null: a return without one)
  const [retOf, setRetOf] = useState<number | null>(null);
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
    // no popup to close: a message with a button for the next one
    ui.toast(
      `${sale ? "Invoice" : "Purchase"} ${saved.number} saved · ${money(saved.amount)}${saved.amount - saved.paid > 0.001 ? ` · ${money(saved.amount - saved.paid)} due` : ""}`,
      "ok",
      { label: sale ? "New sale" : "New purchase", run: openForm },
    );
  };
  const pg = usePages(rows, dq);
  const repeat = async (d: Detail) => {
    if (hasDraft(mode) && !(await ui.confirm({ title: sale ? "Replace the unsaved sale?" : "Replace the unsaved purchase?", text: "The items you had entered but not saved will be lost.", ok: "Replace", cancel: "Keep it", danger: true }))) return;
    // the party with today's balance
    const fresh = d.party ? await api<{ parties: Party[] }>(`/parties?q=${encodeURIComponent(d.party.name)}`).then((x) => x.parties.find((p) => p.id === d.party!.id) ?? null).catch(() => null) : null;
    startRepeat(mode, me, d, fresh);
    setOpenId(null);
    openForm();
  };
  const openForm = () => {
    setFormKey((k) => k + 1);
    setView("form");
  };
  const openReturn = (of: number | null) => {
    setRetOf(of);
    setOpenId(null);
    setFormKey((k) => k + 1);
    setView("return");
  };
  const returned = (saved: Saved | null) => {
    setView("list");
    if (!saved) return;
    load();
    const back = -saved.paid;
    ui.toast(`Return ${saved.number} saved · ${money(-saved.amount)}${back > 0.001 ? ` · ${money(back)} refunded` : " · adjusted in account"}`, "ok");
  };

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
  if (view === "return") return <ReturnForm key={formKey} mode={mode} me={me} active={active} of={retOf} onDone={returned} />;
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
          {/* the less frequent entries: one compact row under the main button */}
          {editor && (
            <div className={"sub-actions" + (sale ? "" : " two")}>
              {sale && (
                <button type="button" className="sub-action" onClick={() => setView("dayend")}>
                  <span className="dot bg-sale">
                    <Icon name="calendar" size={18} />
                  </span>
                  <b>Retail day‑end</b>
                  <small>Counter total</small>
                </button>
              )}
              {sale && (
                <button type="button" className="sub-action" onClick={() => setView("wdayend")}>
                  <span className="dot bg-sale">
                    <Icon name="calendar" size={18} />
                  </span>
                  <b>Wholesale day‑end</b>
                  <small>All parties</small>
                </button>
              )}
              <button type="button" className="sub-action" onClick={() => openReturn(null)}>
                <span className="dot bg-out">
                  <Icon name="ret" size={18} />
                </span>
                <b>{sale ? "Sales return" : "Purchase return"}</b>
                <small>{sale ? "From customer" : "Goods back to supplier"}</small>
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
        <div ref={pg.top} />
        <ul className="list">
          {pg.rows.map((r) => (
            <li key={r.id}>
              <button type="button" className="list-row" onClick={() => setOpenId(r.id)}>
                <div className="lr-top">
                  {r.isReturn ? (
                    <b className="lr-mid">
                      <span className="tag-ret">
                        <Icon name="ret" size={13} stroke={2.2} /> Return
                      </span>{" "}
                      {r.party ?? (sale ? "Walk-in customer" : "No party")}
                    </b>
                  ) : sale && dayEndKind(r.note) ? (
                    <b className="lr-mid">
                      <span className="tag-day">
                        <Icon name="calendar" size={13} stroke={2.2} /> Day total
                      </span>{" "}
                      {dayEndKind(r.note) === "WHOLESALE" ? "Wholesale, all parties" : "Retail counter sales"}
                    </b>
                  ) : (
                    <b className="lr-mid">{r.party ?? (sale ? "Walk-in customer" : "No party")}</b>
                  )}
                  <b className={r.isReturn ? "t-out" : sale ? "t-sale" : "t-purchase"}>{r.isReturn ? `− ${money(-r.amount)}` : money(r.amount)}</b>
                </div>
                <div className="lr-bot">
                  <span>
                    {r.number} · {dateText(r.date)}
                    {r.returnOf ? ` · from ${r.returnOf}` : ""}
                    {sale && r.channel ? ` · ${r.channel === "WHOLESALE" ? "Wholesale" : "Retail"}` : ""}
                    {!sale && r.billNo ? ` · Bill ${r.billNo}` : ""}
                  </span>
                  <StatusChip status={r.status} />
                </div>
              </button>
            </li>
          ))}
        </ul>
        <Pager pg={pg} more={more} loadMore={loadMore} loading={loadingMore} />
      </PullScroll>
      <DetailSheet path={path} id={openId} sale={sale} editor={editor} onClose={() => setOpenId(null)} onRepeat={editor ? repeat : undefined} onReturn={editor ? (d) => openReturn(d.id) : undefined} onOpen={setOpenId} />
    </div>
  );
}

export function DetailSheet({ path, id, sale, editor, onClose, onRepeat, onReturn, onOpen }: { path: string; id: number | null; sale: boolean; editor: boolean; onClose: () => void; onRepeat?: (d: Detail) => void; onReturn?: (d: Detail) => void; onOpen?: (id: number) => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!id) return;
    setD(null);
    setErr("");
    api<Detail>(`${path}/${id}`).then(setD, (e) => setErr(e.message));
  }, [path, id]);
  return (
    <Sheet open={!!id} title={d ? `${d.isReturn ? (sale ? "Sales return" : "Purchase return") : sale ? "Invoice" : "Purchase"} ${d.number}` : sale ? "Invoice" : "Purchase"} onClose={onClose}>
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
          {d.isReturn && (
            <div className="ret-from">
              <Icon name="ret" size={18} stroke={2.2} />
              <span>
                {sale ? "Goods returned by the customer" : "Goods returned to the supplier"}
                {d.returnOf ? (
                  <>
                    {" "}from{" "}
                    {onOpen ? (
                      <button type="button" className="link" style={{ padding: 0, minHeight: 0 }} onClick={() => onOpen(d.returnOf!.id)}>
                        {d.returnOf.number}
                      </button>
                    ) : (
                      <b>{d.returnOf.number}</b>
                    )}{" "}
                    of {dateText(d.returnOf.date)}
                  </>
                ) : null}
              </span>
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
                      {sale && l.cost === null && !d.isReturn ? " · cost pending" : ""}
                    </small>
                  </td>
                  <td>{l.qty != null ? `${qtyText(Math.abs(l.qty))} ${l.unit}` : ""}</td>
                  <td>{l.rate != null ? money(l.rate) : ""}</td>
                  <td>{money(Math.abs(l.amount))}</td>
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
              <span>{d.isReturn ? "Return total" : "Total"}</span>
              <b>{money(Math.abs(d.amount))}</b>
            </div>
            <div>
              <span>{d.isReturn ? (sale ? "Refund paid" : "Refund received") : sale ? "Received" : "Paid"}</span>
              <b>{money(Math.abs(d.paid))}</b>
            </div>
            {d.isReturn ? (
              <div className="grand">
                <span>{sale ? "Taken off what they owe" : "Taken off what we owe"}</span>
                <b>{money(Math.abs(d.outstanding))}</b>
              </div>
            ) : (
              <div className={"grand " + (d.outstanding > 0.001 ? "bad" : "")}>
                <span>{d.dayEndKind === "WHOLESALE" ? "Not received with it" : "Outstanding"}</span>
                <b>{money(d.outstanding)}</b>
              </div>
            )}
            <div className="kv">
              <span>Status</span>
              <StatusChip status={d.status} />
            </div>
          </div>
          {(d.payments.length > 0 || (sale && !d.dayEnd && !d.isReturn && (d.profit != null || d.costPending))) && (
            <Fold
              plain
              id="sale-detail-more"
              title={d.payments.length > 0 && sale && !d.dayEnd && !d.isReturn && (d.profit != null || d.costPending) ? "Payment split & profit" : d.payments.length > 0 ? "Payment split" : "Cost & profit"}
              summary={sale && !d.dayEnd && !d.isReturn && (d.profit != null || d.costPending) ? (d.profit != null ? `Profit ${moneyShort(d.profit)}` : "Cost pending") : d.payments.length === 1 ? d.payments[0].account : `${d.payments.length} accounts`}
            >
              {d.payments.length > 0 && (
                <div className="summary" style={{ marginTop: 0 }}>
                  {d.payments.map((p, i) => (
                    <div key={i} className="sub">
                      <span>{p.account}</span>
                      <span>{money(Math.abs(p.amount))}</span>
                    </div>
                  ))}
                </div>
              )}
            {sale && !d.dayEnd && !d.isReturn && (d.profit != null || d.costPending) && (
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
            {sale && !d.dayEnd && !d.isReturn && d.costPending && (
              <p className="hint" style={{ marginTop: 8 }}>
                Cost pending on {money(d.pendingSales ?? 0)}{d.profit != null ? ": profit is for the items with cost only" : ""}. Add the cost by editing the sale in the web portal.
              </p>
            )}
              <div style={{ height: 12 }} />
            </Fold>
          )}
          {!!d.returns?.length && (
            <div className="ret-list">
              {d.returns.map((r) => (
                <div key={r.id} className={r.cancelled ? "off" : ""}>
                  <span>
                    <Icon name="ret" size={14} stroke={2.2} />{" "}
                    {onOpen ? (
                      <button type="button" className="link" style={{ padding: 0, minHeight: 0 }} onClick={() => onOpen(r.id)}>
                        Return {r.number}
                      </button>
                    ) : (
                      `Return ${r.number}`
                    )}{" "}
                    · {dateText(r.date)}
                  </span>
                  <b className="t-out">− {money(-r.amount)}</b>
                </div>
              ))}
            </div>
          )}
          {onReturn && d.canReturn && (
            <button type="button" className="btn ghost big block" style={{ marginTop: 12 }} onClick={() => onReturn(d)}>
              <Icon name="ret" size={20} /> {d.returns?.some((r) => !r.cancelled) ? "Return more items" : "Return items"}
            </button>
          )}
          {onRepeat && repeatable(d) && (
            <button type="button" className="btn primary big block" style={{ marginTop: 12 }} onClick={() => onRepeat(d)}>
              <Icon name="refresh" size={20} /> {sale ? "Repeat this sale" : "Repeat this purchase"}
            </button>
          )}
          <PdfActions compact q={{ doc: "voucher", id: d.id }} title={`${d.isReturn ? (sale ? "Sales return" : "Purchase return") : sale ? "Invoice" : "Purchase"} ${d.number}`} />
          <p className="hint">{editor ? "To edit or cancel this entry, use the web portal." : "View-only login: entries can't be changed."}</p>
        </div>
      )}
    </Sheet>
  );
}
