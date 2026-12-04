import { useEffect, useMemo, useRef, useState } from "react";
import { api, type Detail, type Me, type Party, type Saved } from "./api";
import { cleanNum, money, moneyShort, newKey, parseNum, qtyText, round2, todayLocal } from "./format";
import { ItemSheet, type Line } from "./ItemSheet";
import { PartyPicker } from "./PartyPicker";
import { AccountChips } from "./AccountChips";
import { Fold, NumInput, useBack, useUi } from "./ui";
import { Icon } from "./icons";
import { CostTag, ProfitSummary } from "./CostMargin";
import { costInputFrom, lineCost, saleTotals } from "./margin";
import { lastAccount, partyChannel, rememberAccount, rememberChannel } from "./remember";

type Draft = {
  clientKey: string;
  date: string;
  channel: "RETAIL" | "WHOLESALE";
  party: Party | null;
  mobile: string;
  billNo: string;
  note: string;
  lines: Line[];
  discount: string;
  /** freight / transportation on the bill (sales and purchases); older drafts have none */
  freight?: string;
  paid: string;
  // full: the whole total is received/paid (the default, so a cash sale needs no tap); none; part: the typed amount
  paidMode?: "full" | "none" | "part";
  accountId: number | null;
};

const draftKey = (mode: string) => `hs_draft_${mode}`;
const blank = (me: Me, mode: string): Draft => ({
  clientKey: newKey(),
  date: todayLocal(),
  channel: "RETAIL",
  party: null,
  mobile: "",
  billNo: "",
  note: "",
  lines: [],
  discount: "",
  freight: "",
  paid: "",
  paidMode: mode === "sale" ? "full" : "none",
  // the payment method used last time for this kind of entry
  accountId: lastAccount(mode === "sale" ? "sale" : "purchase", me.accounts),
});
function loadDraft(mode: string): Draft | null {
  try {
    const d = JSON.parse(localStorage.getItem(draftKey(mode)) ?? "null") as Draft | null;
    return d && Array.isArray(d.lines) ? d : null;
  } catch {
    return null;
  }
}
export const hasDraft = (mode: string) => !!loadDraft(mode)?.lines.length;

/** Lines of a saved entry that can be entered again (items only; day totals and value lines can't). */
export const repeatable = (d: Detail) => !d.dayEnd && d.lines.length > 0 && d.lines.every((l) => l.productId != null && l.qty != null && l.qty > 0 && l.rate != null);
/** Repeat: a new unsaved entry with the same party, sale type, items and prices, dated today. */
export function startRepeat(mode: "sale" | "purchase", me: Me, d: Detail, fresh?: Party | null) {
  const party: Party | null = d.party ? fresh ?? { id: d.party.id, name: d.party.name, phone: d.party.phone, town: null, balance: 0 } : null;
  const draft: Draft = {
    ...blank(me, mode),
    channel: d.channel === "WHOLESALE" ? "WHOLESALE" : "RETAIL",
    party,
    mobile: d.party?.phone ?? "",
    // a sale on account repeats on account; a paid one is paid in full again
    paidMode: mode === "sale" ? (d.paid > 0.001 || !party ? "full" : "none") : d.paid > 0.001 ? "full" : "none",
    lines: d.lines.map((l, i) => ({
      key: `${l.productId}-${Date.now()}-${i}`,
      productId: l.productId!,
      name: l.name,
      groupId: l.groupId ?? 0,
      group: l.group,
      unit: l.unit,
      stock: l.stock ?? 0,
      qty: l.qty!,
      rate: l.rate!,
      ...(mode === "sale" ? { ci: costInputFrom(l.cost ?? null, l.qty) } : {}),
    })),
  };
  try {
    localStorage.setItem(draftKey(mode), JSON.stringify(draft));
  } catch {
    /* storage off */
  }
}

/** New sale invoice or new purchase: items added one by one through the Add Item sheet. */
export function VoucherForm({ mode, me, active, onDone }: { mode: "sale" | "purchase"; me: Me; active: boolean; onDone: (saved: Saved | null) => void }) {
  const ui = useUi();
  const sale = mode === "sale";
  const [d, setD] = useState<Draft>(() => loadDraft(mode) ?? blank(me, mode));
  // a new entry opens straight on the item search; a continued or repeated one opens on the form
  const [sheet, setSheet] = useState<{ edit: Line | null } | null>(() => (d.lines.length ? null : { edit: null }));
  const [saving, setSaving] = useState(false);
  const [showDiscount, setShowDiscount] = useState(false);
  const [showFreight, setShowFreight] = useState(false);
  const busy = useRef(false); // blocks a second tap before the screen updates
  const [error, setError] = useState("");
  const set = (p: Partial<Draft>) => {
    setError("");
    setD((x) => ({ ...x, ...p }));
  };

  // Keep the unsaved invoice on the phone, so closing the app or a crash doesn't lose the items
  useEffect(() => {
    try {
      if (d.lines.length || d.party || d.note) localStorage.setItem(draftKey(mode), JSON.stringify(d));
      else localStorage.removeItem(draftKey(mode));
    } catch {
      /* storage full or blocked: the form still works */
    }
  }, [d, mode]);

  const subtotal = useMemo(() => round2(d.lines.reduce((a, l) => a + round2(l.qty * l.rate), 0)), [d.lines]);
  const discount = sale ? parseNum(d.discount) || 0 : 0;
  const freight = parseNum(d.freight ?? "") || 0;
  // freight is added to the bill, not to the goods: profit stays on the items
  const goods = round2(subtotal - discount);
  const total = round2(goods + freight);
  // drafts from older versions have no paidMode: they keep the typed amount
  const paidMode = d.paidMode ?? "part";
  const paidN = paidMode === "full" ? Math.max(0, total) : paidMode === "none" ? 0 : parseNum(d.paid) || 0;
  const outstanding = round2(total - paidN);
  // Cost & Margin (optional): cost of each item from what was typed; null = Cost pending, never zero
  const costOf = (l: Line) => (l.ci ? lineCost(round2(l.qty * l.rate), l.qty, l.ci) : null);
  const share = subtotal > 0 ? goods / subtotal : 1;
  const totals = sale ? saleTotals(d.lines.map((l) => ({ sales: round2(round2(l.qty * l.rate) * share), cost: costOf(l) }))) : null;

  const cancel = async () => {
    if (saving) return;
    const dirty = d.lines.length > 0 || !!d.party || !!d.note.trim();
    if (dirty && !(await ui.confirm({ title: sale ? "Discard this invoice?" : "Discard this purchase?", text: `${d.lines.length} item${d.lines.length === 1 ? "" : "s"} entered will be lost.`, ok: "Discard", cancel: "Keep editing", danger: true }))) return;
    localStorage.removeItem(draftKey(mode));
    onDone(null);
  };
  useBack(active && !sheet, cancel);
  // The bottom bar hides while the form is on screen, so Save sits at the bottom with nothing below it
  useEffect(() => {
    if (!active) return;
    document.body.classList.add("in-form");
    return () => document.body.classList.remove("in-form");
  }, [active]);

  const removeLine = async (l: Line) => {
    if (await ui.confirm({ title: "Remove item?", text: `${l.name}, ${qtyText(l.qty)} × ${money(l.rate)}`, ok: "Remove", danger: true })) set({ lines: d.lines.filter((x) => x.key !== l.key) });
  };

  const save = async () => {
    if (busy.current) return;
    let problem = "";
    if (!d.date) problem = "Choose the date.";
    else if (!d.lines.length) problem = "Add at least one item.";
    else if (discount < 0 || discount > subtotal) problem = "Discount can't be more than the subtotal.";
    else if (freight < 0) problem = "Freight can't be below zero.";
    else if (paidN > total + 0.001) problem = `${sale ? "Amount received" : "Amount paid"} can't be more than the total.`;
    else if (paidN > 0 && !d.accountId) problem = "Choose the payment method.";
    else if (sale && d.lines.some((l) => (costOf(l) ?? 0) < 0)) problem = "An item's cost is below zero. Check its margin.";
    else if (outstanding > 0.001 && !d.party) problem = sale ? `${money(outstanding)} is unpaid. Choose the party to put it on their account, or enter the full amount received.` : `${money(outstanding)} is unpaid. Choose the party, or enter the full amount paid.`;
    if (problem) {
      setError(problem);
      return;
    }
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const body = sale
        ? { clientKey: d.clientKey, date: d.date, channel: d.channel, partyId: d.party?.id ?? null, mobile: d.mobile.trim() || null, note: d.note.trim() || null, discount, freight, received: paidN, accountId: paidN > 0 ? d.accountId : null, lines: d.lines.map((l) => ({ productId: l.productId, qty: l.qty, rate: l.rate, cost: costOf(l) })) }
        : { clientKey: d.clientKey, date: d.date, partyId: d.party?.id ?? null, billNo: d.billNo.trim() || null, note: d.note.trim() || null, freight, paid: paidN, accountId: paidN > 0 ? d.accountId : null, lines: d.lines.map((l) => ({ productId: l.productId, qty: l.qty, rate: l.rate })) };
      const saved = await api<Saved>(sale ? "/sales" : "/purchases", { method: "POST", body, timeoutMs: 45000 });
      localStorage.removeItem(draftKey(mode));
      if (paidN > 0) rememberAccount(sale ? "sale" : "purchase", d.accountId);
      if (sale && d.party) rememberChannel(d.party.id, d.channel);
      onDone(saved);
    } catch (e) {
      // The same entry key is sent again on retry, so a save that did reach the server is never made twice.
      setError((e as Error).message);
      ui.toast((e as Error).message, "error");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="screen form-screen">
      <header className="bar">
        <button type="button" className="icon-btn" aria-label="Back" onClick={cancel}>
          <Icon name="back" size={24} />
        </button>
        <h1>{sale ? "New sale" : "New purchase"}</h1>
      </header>
      <div className="scroll pad">
        <div className="form-card">
        <div className="row2">
          <label className="field">
            <span>{sale ? "Date" : "Purchase date"}</span>
            <input className="input" type="date" value={d.date} max="2099-12-31" onChange={(e) => set({ date: e.target.value })} />
          </label>
          {sale ? (
            <div className="field">
              <span>Sale type</span>
              <div className="seg fit">
                {(["RETAIL", "WHOLESALE"] as const).map((c) => (
                  <button type="button" key={c} className={d.channel === c ? "on" : ""} onClick={() => set({ channel: c })}>
                    {c === "RETAIL" ? "Retail" : "Wholesale"}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <label className="field">
              <span>Supplier invoice no.</span>
              <input className="input" value={d.billNo} placeholder="Optional" maxLength={60} onChange={(e) => set({ billNo: e.target.value })} />
            </label>
          )}
        </div>

        <div className="field">
          <span>Party</span>
          <PartyPicker
            kind={sale ? "CUSTOMER" : "SUPPLIER"}
            label="Party"
            value={d.party}
            onChange={(p) => {
              // the sale type used last time for this party
              const ch = sale && p ? partyChannel(p.id) : null;
              set({ party: p, mobile: p?.phone ?? (sale && !p ? d.mobile : ""), ...(ch ? { channel: ch } : {}) });
            }}
            none={sale ? { label: "Walk-in customer", hint: "No account. Must be paid in full." } : { label: "No party (cash purchase)", hint: "Must be paid in full." }}
          />
        </div>
        </div>

        <div className="section-head">
          <h2>Items {d.lines.length > 0 && <span className="count">{d.lines.length}</span>}</h2>
        </div>
        {d.lines.length === 0 && <div className="empty small">No items yet. Tap “Add item” below.</div>}
        <ul className="lines">
          {d.lines.map((l) => (
            <li key={l.key} className="line">
              <button type="button" className="line-main" onClick={() => setSheet({ edit: l })} aria-label={`Edit ${l.name}`}>
                <b>{l.name}</b>
                <small>
                  {l.group} · {qtyText(l.qty)} {l.unit} × {money(l.rate)}
                </small>
                {sale && <CostTag sales={round2(l.qty * l.rate)} cost={costOf(l)} />}
              </button>
              <div className="line-amt">{money(round2(l.qty * l.rate))}</div>
              <button type="button" className="icon-btn del" aria-label={`Remove ${l.name}`} onClick={() => removeLine(l)}>
                <Icon name="trash" size={19} />
              </button>
            </li>
          ))}
        </ul>
        <button type="button" className="btn add big block" onClick={() => setSheet({ edit: null })}>
          <Icon name="plus" size={22} stroke={2.2} /> Add item
        </button>

        <div className="summary">
          <div>
            <span>Subtotal</span>
            <b>{money(subtotal)}</b>
          </div>
          {sale && (showDiscount || discount > 0) && (
            <div>
              <span>Discount</span>
              <span className="sum-input">
                <NumInput label="Discount" value={d.discount} onChange={(v) => set({ discount: v })} />
              </span>
            </div>
          )}
          {sale && !showDiscount && !(discount > 0) && (
            <div>
              <button type="button" className="link" style={{ paddingLeft: 0 }} onClick={() => setShowDiscount(true)}>
                + Add discount
              </button>
            </div>
          )}
          {(showFreight || freight > 0) && (
            <div>
              <span>Freight / transport</span>
              <span className="sum-input">
                <NumInput label="Freight" value={d.freight ?? ""} onChange={(v) => set({ freight: v })} />
              </span>
            </div>
          )}
          {!showFreight && !(freight > 0) && (
            <div>
              <button type="button" className="link" style={{ paddingLeft: 0 }} onClick={() => setShowFreight(true)}>
                + Add freight / transport
              </button>
            </div>
          )}
          <div className="grand">
            <span>{sale ? "Invoice total" : "Purchase total"}</span>
            <b>{money(total)}</b>
          </div>
          <div>
            <span>{sale ? "Amount received" : "Amount paid"}</span>
            <span className="sum-input">
              <NumInput label={sale ? "Amount received" : "Amount paid"} value={paidMode === "full" ? (total > 0 ? cleanNum(total.toFixed(2)) : "") : paidMode === "none" ? "" : d.paid} onChange={(v) => set({ paid: v, paidMode: "part" })} />
            </span>
          </div>
          <div className="quick" role="radiogroup" aria-label={sale ? "Amount received" : "Amount paid"}>
            {(() => {
              const full = paidMode === "full" || (total > 0 && Math.abs(paidN - total) < 0.005);
              const none = !full && paidN === 0;
              return (
                <>
                  {!full && !none && <span className="part-tag">Part {sale ? "received" : "paid"}</span>}
                  <button type="button" role="radio" aria-checked={full} className={"btn small choice" + (full ? " on" : "")} onClick={() => set({ paidMode: "full", paid: "" })}>
                    {full && <Icon name="check" size={16} stroke={2.6} />} Full amount
                  </button>
                  <button type="button" role="radio" aria-checked={none} className={"btn small choice" + (none ? " on" : "")} onClick={() => set({ paidMode: "none", paid: "" })}>
                    {none && <Icon name="check" size={16} stroke={2.6} />} {sale ? "On credit" : "Nothing paid"}
                  </button>
                </>
              );
            })()}
          </div>
          {paidN > 0 && (
          <div className="field">
            <span>Payment method</span>
            <AccountChips accounts={me.accounts} value={d.accountId} onChange={(id) => set({ accountId: id })} />
          </div>
          )}
          <div className={"grand " + (outstanding > 0.001 ? "bad" : "")}>
            <span>{sale ? "Outstanding balance" : "Outstanding payable"}</span>
            <b>{money(outstanding)}</b>
          </div>
        </div>
        {totals && totals.totalSales > 0 && (
          <Fold id="sale-form-profit" title="Profit" tone="bg-in" icon={<Icon name="sales" />} summary={totals.costedLines ? `${moneyShort(totals.profit)}${totals.marginPct != null ? ` · ${totals.marginPct}%` : ""}${totals.complete ? "" : " · part pending"}` : "Cost pending"}>
            <ProfitSummary t={totals} />
          </Fold>
        )}
        {/* optional details: one tap away, their values show on the closed header */}
        <Fold
          id={"form-extra-" + mode}
          title={sale ? "Mobile & remarks" : "Remarks"}
          tone="bg-brand"
          icon={<Icon name="note" />}
          summary={[sale ? d.mobile.trim() : "", d.note.trim()].filter(Boolean).join(" · ") || "Optional"}
          open={/mobile|remark/i.test(error)}
        >
        <div className="pad-in">
        {sale && (
          <label className="field">
            <span>Customer mobile (optional)</span>
            <input className="input" type="tel" inputMode="tel" placeholder="Optional" maxLength={20} value={d.mobile} onChange={(e) => set({ mobile: e.target.value.replace(/[^\d+\-\s]/g, "") })} />
          </label>
        )}
        <label className="field">
          <span>Remarks (optional)</span>
          <input className="input" placeholder="Optional" maxLength={300} value={d.note} onChange={(e) => set({ note: e.target.value })} />
        </label>
        </div>
        </Fold>
        <div style={{ height: 14 }} />
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
      </div>
      <div className="save-bar">
        <button type="button" className="btn primary big block" disabled={saving} onClick={save}>
          {saving ? "Saving…" : sale ? `Save sale · ${money(total)}` : `Save purchase · ${money(total)}`}
        </button>
      </div>
      <ItemSheet
        open={!!sheet}
        mode={mode}
        groups={me.groups}
        edit={sheet?.edit ?? null}
        onClose={() => setSheet(null)}
        onSave={(l, more) => {
          set({ lines: sheet?.edit ? d.lines.map((x) => (x.key === l.key ? l : x)) : [...d.lines, l] });
          if (!more) setSheet(null);
        }}
      />
    </div>
  );
}
