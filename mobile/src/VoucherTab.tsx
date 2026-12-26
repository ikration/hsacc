import { useCallback, useEffect, useRef, useState } from "react";
import { MoreButton } from "./nav";
import { api, canEdit, dayEndKind, type Detail, type Me, type Party, type Row, type Saved, type TodayFigures } from "./api";
import { dateText, initials, money, moneyShort, nice, qtyText, timeText, whenText } from "./format";
import { hasDraft, repeatable, startRepeat, VoucherForm } from "./VoucherForm";
import { DayEndForm } from "./DayEndForm";
import { ReturnForm } from "./ReturnForm";
import { WholesaleDayEndForm } from "./WholesaleDayEndForm";
import { PdfActions } from "./pdf";
import { WhatsAppButton } from "./share";
import { Empty, Kv, Page, Pager, PullScroll, Section, Sheet, Spinner, StatusChip, TxRow, useBack, useDebounced, usePages, useUi } from "./ui";
import { Icon } from "./icons";

/** How many of the latest entries the main screen shows; the rest are one tap away under "View all". */
const RECENT = 8;

/** Avatar of an entry in a list: initials of the party, or an icon for returns, day totals and walk-in sales. */
export function rowAvatar(r: { party: string | null; isReturn?: boolean; note?: string | null }, sale: boolean) {
  if (r.isReturn) return <span className="av ret"><Icon name="ret" size={18} stroke={2} /></span>;
  if (sale && dayEndKind(r.note)) return <span className="av day"><Icon name="calendar" size={18} stroke={2} /></span>;
  if (!r.party) return <span className="av"><Icon name="user" size={18} stroke={2} /></span>;
  return <span className="av">{initials(nice(r.party))}</span>;
}

/** The list row of a sale / purchase: name, number, date / time, total and payment status. Nothing more. */
function EntryRow({ r, sale, onOpen }: { r: Row; sale: boolean; onOpen: (id: number) => void }) {
  const day = sale ? dayEndKind(r.note) : null;
  const name = r.isReturn ? nice(r.party) || (sale ? "Walk-in customer" : "No party") : day ? (day === "WHOLESALE" ? "Wholesale day total" : "Retail day total") : nice(r.party) || (sale ? "Walk-in customer" : "No party");
  return (
    <li>
      <TxRow
        name={name}
        avatar={rowAvatar(r, sale)}
        tag={r.isReturn ? <span className="tx-tag">Return</span> : undefined}
        meta={
          <>
            {r.number} · {whenText(r.date, r.at)}
          </>
        }
        amount={<span className={r.isReturn ? "t-out" : ""}>{r.isReturn ? `− ${money(-r.amount)}` : money(r.amount)}</span>}
        status={<StatusChip status={r.status} />}
        off={r.status === "Cancelled"}
        onClick={() => onOpen(r.id)}
      />
    </li>
  );
}

/** Sales or Purchase tab: today's figures, the latest entries, View all, and one New Sale / New Purchase button. */
export function VoucherTab({ mode, me, active }: { mode: "sale" | "purchase"; me: Me; active: boolean }) {
  const ui = useUi();
  const sale = mode === "sale";
  const editor = canEdit(me);
  const path = sale ? "/sales" : "/purchases";
  const [view, setView] = useState<"list" | "all" | "form" | "dayend" | "wdayend" | "return">("list");
  // the sale / purchase a return is made from (null: a return without one)
  const [retOf, setRetOf] = useState<number | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim(), 300);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [today, setToday] = useState<TodayFigures | null>(null);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [err, setErr] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const [menu, setMenu] = useState(false);
  const [draft, setDraft] = useState(() => hasDraft(mode));
  const seq = useRef(0);
  const loaded = useRef(false);

  const load = useCallback(async () => {
    const n = ++seq.current;
    setErr("");
    try {
      const r = await api<{ rows: Row[]; more: boolean; today?: TodayFigures }>(`${path}?q=${encodeURIComponent(dq)}`);
      if (n !== seq.current) return;
      setRows(r.rows);
      setMore(r.more);
      if (!dq) setToday(r.today ?? null);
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
  const closeAll = () => {
    setQ("");
    setView("list");
  };
  useBack(active && view === "all" && !openId, closeAll);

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

  const detail = <DetailSheet path={path} id={openId} sale={sale} editor={editor} onClose={() => setOpenId(null)} onRepeat={editor ? repeat : undefined} onReturn={editor ? (d) => openReturn(d.id) : undefined} onOpen={setOpenId} onChanged={load} />;
  const errBox = err && (
    <div className="pad">
      <div className="error-box">
        {err}{" "}
        <button type="button" className="link" onClick={load}>
          Try again
        </button>
      </div>
    </div>
  );

  // ---------- View all: the complete history with search, 10 a page ----------
  if (view === "all")
    return (
      <div className="screen">
        <header className="bar">
          <button type="button" className="icon-btn" aria-label="Back" onClick={closeAll}>
            <Icon name="back" size={24} />
          </button>
          <h1>{sale ? "All sales" : "All purchases"}</h1>
        </header>
        <PullScroll onRefresh={load}>
          <div className="pad top">
            <input className="input search" type="search" autoFocus placeholder={sale ? "Search invoice, party, remarks" : "Search purchase, party, bill"} value={q} onChange={(e) => setQ(e.target.value)} enterKeyHint="search" />
          </div>
          {errBox}
          {!rows && !err && <Spinner />}
          {rows && rows.length === 0 && <Empty title={dq ? "Nothing found" : sale ? "No sales yet" : "No purchases yet"} text={dq ? "Try another name or number." : undefined} />}
          <div ref={pg.top} />
          <ul className="list tx-list">
            {pg.rows.map((r) => (
              <EntryRow key={r.id} r={r} sale={sale} onOpen={setOpenId} />
            ))}
          </ul>
          <Pager pg={pg} more={more} loadMore={loadMore} loading={loadingMore} />
        </PullScroll>
        {detail}
      </div>
    );

  // today's figures: from the server, or (older portal) from the entries loaded
  const fig: TodayFigures | null =
    today ??
    (rows
      ? rows
          .filter((r) => r.date === me.today && r.status !== "Cancelled")
          .reduce((a, r) => ({ ...a, total: a.total + r.amount, count: a.count + (r.isReturn ? 0 : 1), pending: a.pending + (r.isReturn ? 0 : Math.max(0, r.amount - r.paid)) }), { date: me.today, total: 0, count: 0, pending: 0 })
      : null);
  const recent = (rows ?? []).slice(0, RECENT);
  const noun = sale ? (fig?.count === 1 ? "invoice" : "invoices") : fig?.count === 1 ? "bill" : "bills";

  return (
    <div className="screen">
      <header className="bar">
        <h1>{sale ? "Sales" : "Purchases"}</h1>
        <button type="button" className="icon-btn" aria-label={sale ? "Search sales" : "Search purchases"} onClick={() => setView("all")}>
          <Icon name="search" size={21} />
        </button>
        <button type="button" className="icon-btn" aria-label="More options" onClick={() => setMenu(true)}>
          <Icon name="dots" size={21} />
        </button>
        <MoreButton />
      </header>
      <PullScroll onRefresh={load}>
        {/* today at a glance: one figure, two small numbers */}
        <div className="glance">
          <div className="gl-l">{sale ? "Today's sales" : "Today's purchases"}</div>
          <div className="gl-v">{fig ? money(fig.total) : "—"}</div>
          <div className="gl-s">
            <span>
              <b>{fig?.count ?? 0}</b> {noun}
            </span>
            <span className="sep" />
            <span className={fig && fig.pending > 0.001 ? "due" : ""}>
              <b>{fig ? moneyShort(fig.pending) : "—"}</b> {sale ? "pending" : "payable"}
            </span>
          </div>
        </div>
        {!editor && <div className="pad"><div className="hint">View-only login: you can open entries and download their PDFs.</div></div>}
        <div className="cap">
          <span>Recent</span>
          {rows && rows.length > 0 && (
            <button type="button" className="link small" onClick={() => setView("all")}>
              View all
            </button>
          )}
        </div>
        {errBox}
        {!rows && !err && <Spinner />}
        {rows && rows.length === 0 && <Empty title={sale ? "No sales yet" : "No purchases yet"} text={editor ? `Tap “${sale ? "New sale" : "New purchase"}” to add the first one.` : undefined} />}
        <ul className="list tx-list">
          {recent.map((r) => (
            <EntryRow key={r.id} r={r} sale={sale} onOpen={setOpenId} />
          ))}
        </ul>
        {rows && (rows.length > RECENT || more) && (
          <button type="button" className="view-all" onClick={() => setView("all")}>
            {sale ? "View all sales" : "View all purchases"} <Icon name="chevron" size={16} />
          </button>
        )}
        {editor && <div className="fab-space" />}
      </PullScroll>
      {/* the main action floats at the bottom right, always in the same place */}
      {editor && (
        <button type="button" className={"fab" + (draft ? " draft" : "")} onClick={openForm}>
          <Icon name={draft ? "edit" : "plus"} size={22} stroke={2.2} />
          <span>{draft ? (sale ? "Continue unsaved sale" : "Continue unsaved purchase") : sale ? "New sale" : "New purchase"}</span>
        </button>
      )}
      {/* the less frequent entries and actions, one tap away */}
      <Sheet open={menu} title={sale ? "Sales options" : "Purchase options"} onClose={() => setMenu(false)}>
        <ul className="menu flat opt-menu">
          {editor && sale && (
            <li>
              <button type="button" onClick={() => (setMenu(false), setView("dayend"))}>
                <Icon name="calendar" /> <span className="grow">Retail day‑end total</span>
              </button>
            </li>
          )}
          {editor && sale && (
            <li>
              <button type="button" onClick={() => (setMenu(false), setView("wdayend"))}>
                <Icon name="calendar" /> <span className="grow">Wholesale day‑end total</span>
              </button>
            </li>
          )}
          {editor && (
            <li>
              <button type="button" onClick={() => (setMenu(false), openReturn(null))}>
                <Icon name="ret" /> <span className="grow">{sale ? "Sales return" : "Purchase return"}</span>
              </button>
            </li>
          )}
          <li>
            <button type="button" onClick={() => (setMenu(false), setView("all"))}>
              <Icon name="history" /> <span className="grow">{sale ? "All sales" : "All purchases"}</span>
            </button>
          </li>
          <li>
            <button type="button" onClick={() => (setMenu(false), setRows(null), load())}>
              <Icon name="refresh" /> <span className="grow">Refresh</span>
            </button>
          </li>
        </ul>
      </Sheet>
      {detail}
    </div>
  );
}

/** A sale or purchase (or its return) on its own page, in sections: the list shows only the essentials. */
export function DetailSheet({ path, id, sale, editor, onClose, onRepeat, onReturn, onOpen, onChanged }: { path: string; id: number | null; sale: boolean; editor: boolean; onClose: () => void; onRepeat?: (d: Detail) => void; onReturn?: (d: Detail) => void; onOpen?: (id: number) => void; onChanged?: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState("");
  const ui = useUi();
  const [busy, setBusy] = useState(false);
  // a sale saved as the wrong type (retail instead of wholesale, or the other way round)
  const canChangeType = !!d && editor && sale && !d.isReturn && !d.dayEnd && d.status !== "Cancelled";
  const changeType = async () => {
    if (!d || busy) return;
    const to = d.channel === "WHOLESALE" ? "RETAIL" : "WHOLESALE";
    const label = to === "WHOLESALE" ? "Wholesale" : "Retail";
    if (to === "WHOLESALE" && !d.party) {
      ui.toast("A wholesale sale needs a party. Edit the sale in the web portal to choose the party and change the type.", "error");
      return;
    }
    const ok = await ui.confirm({ title: `Change to ${label}?`, text: `${d.number} becomes a ${label.toLowerCase()} sale. Only the sale type changes: amounts, stock, the customer's account and cash / bank stay as they are.`, ok: `Make it ${label}` });
    if (!ok) return;
    setBusy(true);
    try {
      setD(await api<Detail>(`${path}/${d.id}`, { method: "POST", body: { channel: to } }));
      ui.toast(`${d.number} is now a ${label.toLowerCase()} sale.`);
      onChanged?.();
    } catch (e) {
      ui.toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!id) return;
    setD(null);
    setErr("");
    api<Detail>(`${path}/${id}`).then(setD, (e) => setErr(e.message));
  }, [path, id]);
  const kind = d?.isReturn ? (sale ? "Sales return" : "Purchase return") : sale ? "Invoice" : "Purchase";
  const partyName = d ? nice(d.party?.name) || (sale ? "Walk-in customer" : "No party") : "";
  const showProfit = !!d && sale && !d.dayEnd && !d.isReturn && (d.profit != null || d.costPending);
  const time = d ? timeText(d.at) : "";
  return (
    <Page open={!!id} title={d ? `${kind} ${d.number}` : kind} onClose={onClose} actions={d && <WhatsAppButton q={{ doc: "voucher", id: d.id }} title={`${kind} ${d.number}`} />}>
      {err && <div className="pad top"><div className="error-box">{err}</div></div>}
      {!d && !err && <Spinner />}
      {d && (
        <div className="detail">
          {/* 1. at a glance */}
          <div className="hero">
            <div className="hero-n">{d.dayEnd ? (d.dayEndKind === "WHOLESALE" ? "Wholesale day-end total" : "Retail day-end total") : partyName}</div>
            <div className={"hero-v" + (d.isReturn ? " t-out" : "")}>{d.isReturn ? `− ${money(Math.abs(d.amount))}` : money(d.amount)}</div>
            <div className="hero-s">
              <StatusChip status={d.status} />
              <span>
                {" · "}
                {dateText(d.date)}
                {sale && d.channel && !d.dayEnd ? ` · ${d.channel === "WHOLESALE" ? "Wholesale" : "Retail"}` : ""}
              </span>
            </div>
          </div>

          {d.isReturn && (
            <div className="pad">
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
            </div>
          )}

          {/* 2. transaction information */}
          <Section title={d.isReturn ? "Return" : sale ? "Invoice" : "Purchase"}>
            <Kv k="Number">{d.number}</Kv>
            <Kv k="Date">{dateText(d.date)}</Kv>
            {time && <Kv k="Entered at">{time}</Kv>}
            {sale && d.channel && !d.dayEnd && (
              <Kv k="Sale type">
                {d.channel === "WHOLESALE" ? "Wholesale" : "Retail"}
                {canChangeType && (
                  <button type="button" className="link type-change" disabled={busy} onClick={changeType}>
                    {busy ? "Changing…" : `Change to ${d.channel === "WHOLESALE" ? "Retail" : "Wholesale"}`}
                  </button>
                )}
              </Kv>
            )}
            {d.billNo && <Kv k="Supplier invoice">{d.billNo}</Kv>}
          </Section>

          {/* 3. customer / supplier */}
          {!d.dayEnd && (
            <Section title={sale ? "Customer" : "Supplier"}>
              <Kv k="Name">{partyName}</Kv>
              {d.party?.phone && <Kv k="Mobile">{d.party.phone}</Kv>}
            </Section>
          )}

          {/* day-end totals: the day's figures in place of items */}
          {d.dayEnd && (
            <Section title="Day total">
              <Kv k="Day's sales">{moneyShort(d.amount)}</Kv>
              <Kv k={`Margin${d.marginPct != null ? ` · ${d.marginPct}%` : ""}`}>{d.profit != null ? moneyShort(d.profit) : d.costPending ? "Cost pending" : "Needs portal update"}</Kv>
              {d.lines[0]?.group && <Kv k="Group">{d.lines[0].group}</Kv>}
              {d.cost != null && <Kv k="Cost">{moneyShort(d.cost)}</Kv>}
            </Section>
          )}

          {/* 4. products and quantities */}
          {!d.dayEnd && (
            <Section title={`Items · ${d.lines.length}`}>
              <ul className="item-rows">
                {d.lines.map((l, i) => (
                  <li key={i}>
                    <div className="ir-1">
                      <b>{l.name}</b>
                      <b className="ir-a">{money(Math.abs(l.amount))}</b>
                    </div>
                    <div className="ir-2">
                      {l.qty != null ? `${qtyText(Math.abs(l.qty))} ${l.unit}` : ""}
                      {l.rate != null ? ` × ${money(l.rate)}` : ""}
                      {l.group ? `${l.qty != null || l.rate != null ? " · " : ""}${l.group}` : ""}
                      {sale && l.cost === null && !d.isReturn ? <span className="warn-t"> · cost pending</span> : ""}
                    </div>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {/* 5. payment breakdown */}
          <Section title="Payment">
            {(d.discount > 0 || (d.freight ?? 0) > 0) && <Kv k="Subtotal">{money(d.subtotal)}</Kv>}
            {d.discount > 0 && <Kv k="Discount">− {money(d.discount)}</Kv>}
            {(d.freight ?? 0) > 0 && <Kv k="Freight / transport">{money(d.freight ?? 0)}</Kv>}
            <Kv k={d.isReturn ? "Return total" : "Total"} strong>
              {money(Math.abs(d.amount))}
            </Kv>
            <Kv k={d.isReturn ? (sale ? "Refund paid" : "Refund received") : sale ? (d.settled?.length ? "Received at sale" : "Received") : "Paid"}>{money(Math.abs(d.paid))}</Kv>
            {!!d.settled?.length && <Kv k="Received later">{money(d.settled.reduce((a, x) => a + x.amount, 0))}</Kv>}
            {d.isReturn ? (
              <Kv k={sale ? "Taken off Receivable (In)" : "Taken off Payable (Out)"} strong>
                {money(Math.abs(d.outstanding))}
              </Kv>
            ) : (
              <Kv k={d.dayEndKind === "WHOLESALE" ? "Not received with it" : "Outstanding"} strong tone={d.outstanding > 0.001 ? "bad" : undefined}>
                {money(d.outstanding)}
              </Kv>
            )}
          </Section>

          {/* 6. payment history: how it was paid, and returns made from it */}
          {(d.payments.length > 0 || !!d.settled?.length || !!d.returns?.length) && (
            <Section title="Payment history">
              {d.payments.map((p, i) => (
                <Kv key={i} k={<><Icon name={d.isReturn ? "arrowOut" : "arrowIn"} size={15} stroke={2} /> {p.account}</>}>
                  {money(Math.abs(p.amount))}
                </Kv>
              ))}
              {d.settled?.map((x) => (
                <Kv key={"r" + x.id} k={<><Icon name="arrowIn" size={15} stroke={2} /> {x.number} · {dateText(x.date)}{x.account ? ` · ${x.account}` : ""}</>}>
                  {money(x.amount)}
                </Kv>
              ))}
              {d.returns?.map((r) => (
                <div key={r.id} className={"kv2" + (r.cancelled ? " off" : "")}>
                  <span>
                    <Icon name="ret" size={15} stroke={2} />{" "}
                    {onOpen ? (
                      <button type="button" className="link inline" onClick={() => onOpen(r.id)}>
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
            </Section>
          )}

          {/* sales: cost, profit and margin */}
          {showProfit && (
            <Section title="Profit">
              <Kv k="Cost">{d.cost != null ? moneyShort(d.cost) : "Pending"}</Kv>
              <Kv k="Profit" tone={d.profit != null && d.profit < 0 ? "bad" : d.profit != null ? "good" : undefined}>
                {d.profit != null ? moneyShort(d.profit) : "—"}
              </Kv>
              <Kv k="Margin">{d.marginPct != null ? `${d.marginPct}%` : "—"}</Kv>
              {d.costPending && (
                <p className="hint sec-note">
                  Cost pending on {money(d.pendingSales ?? 0)}
                  {d.profit != null ? ": profit is for the items with cost only" : ""}. Add the cost by editing the sale in the web portal.
                </p>
              )}
            </Section>
          )}

          {/* 7. notes */}
          {((d.note && !d.dayEnd) || d.dayEndNotes) && (
            <Section title="Notes">
              <p className="note-text">{d.dayEnd ? d.dayEndNotes : d.note}</p>
            </Section>
          )}

          {/* 8. invoice PDF (with the shop's payment details and QR, as set in the portal) */}
          <Section title={sale && !d.isReturn ? "Invoice PDF" : "PDF"}>
            <div className="sec-pad">
              <PdfActions q={{ doc: "voucher", id: d.id }} title={`${kind} ${d.number}`} />
            </div>
          </Section>

          {/* 9. actions */}
          {((onRepeat && repeatable(d)) || (onReturn && d.canReturn)) && (
            <div className="pad act-col">
              {onRepeat && repeatable(d) && (
                <button type="button" className="btn primary big block" onClick={() => onRepeat(d)}>
                  <Icon name="refresh" size={20} /> {sale ? "Repeat this sale" : "Repeat this purchase"}
                </button>
              )}
              {onReturn && d.canReturn && (
                <button type="button" className="btn ghost big block" onClick={() => onReturn(d)}>
                  <Icon name="ret" size={20} /> {d.returns?.some((r) => !r.cancelled) ? "Return more items" : "Return items"}
                </button>
              )}
            </div>
          )}
          <p className="hint center pad">{editor ? "To edit or cancel this entry, use the web portal." : "View-only login: entries can't be changed."}</p>
        </div>
      )}
    </Page>
  );
}
