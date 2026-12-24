"use client";
import { Fragment, useActionState, useMemo, useState } from "react";
import { saveClosing } from "@/lib/actions";
import { FormMessage, Submit, useKeepForm } from "./forms";
import { inputCls, btnGhost, btnPrimary, segBtn, segWrap, Empty, Section, Stat, Stats } from "./ui";
import { Icon } from "./icons";
import { ProductPicker, findProduct, type ProductOpt, type GroupOpt } from "./product-picker";
import { SearchSelect } from "./search-select";

type Mode = "SALES" | "PROFIT" | "MARGIN_PCT" | "MARKUP_PCT";
export type ClosingRowIn = {
  productId: number;
  groupId: number | null;
  productName: string;
  unit: string;
  openingQty: number;
  openingValue: number;
  inQty: number;
  inValue: number;
  avgCost: number;
  adjQty: number;
};
type Ch = { qty: string; value: string };
type RowState = ClosingRowIn & { mode: Mode; retail: Ch; wholesale: Ch };
type Opt = { id: number; name: string };

const MODES: { m: Mode; label: string; short: string }[] = [
  { m: "SALES", label: "Sales amount ₹", short: "Sales ₹" },
  { m: "PROFIT", label: "Profit ₹", short: "Profit ₹" },
  { m: "MARGIN_PCT", label: "Gross margin % (profit ÷ sales)", short: "Margin %" },
  { m: "MARKUP_PCT", label: "Markup % (profit ÷ cost)", short: "Markup %" },
];

const num = (s: string) => (s.trim() === "" || isNaN(Number(s)) ? 0 : Number(s));
const r2 = (x: number) => Math.round(x * 100) / 100;
const f2 = (x: number) => x.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fq = (x: number) => (Number.isInteger(x) ? String(x) : String(Math.round(x * 1000) / 1000));

function salesOf(mode: Mode, v: number, cost: number) {
  if (mode === "SALES") return r2(v);
  if (mode === "PROFIT") return r2(cost + v);
  if (mode === "MARGIN_PCT") return v < 100 ? r2(cost / (1 - v / 100)) : NaN;
  return r2(cost * (1 + v / 100));
}

export function ClosingForm({
  date,
  rows: rowsIn,
  lines,
  products,
  groups,
  accounts,
  customers,
  receipts: recIn,
  credits: credIn,
  defaultMode,
  holiday: holidayIn,
  note: noteIn,
}: {
  date: string;
  rows: ClosingRowIn[];
  lines: { productId: number; channel: "RETAIL" | "WHOLESALE"; qty: string; inputMode: Mode; inputValue: string }[];
  products: ProductOpt[];
  groups: GroupOpt[];
  accounts: Opt[];
  customers: Opt[];
  receipts: { accountId: number; amount: string }[];
  credits: { partyId: number; amount: string }[];
  defaultMode: Mode;
  holiday: boolean;
  note: string;
}) {
  const [state, action, busy] = useActionState(saveClosing, undefined);
  const onSubmit = useKeepForm(action);
  const [groupF, setGroupF] = useState<number | null | "">("");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<RowState[]>(() =>
    rowsIn.map((r) => {
      const ls = lines.filter((l) => l.productId === r.productId);
      const rl = ls.find((l) => l.channel === "RETAIL");
      const wl = ls.find((l) => l.channel === "WHOLESALE");
      return {
        ...r,
        mode: (rl ?? wl)?.inputMode ?? defaultMode,
        retail: { qty: rl?.qty ?? "", value: rl?.inputValue ?? "" },
        wholesale: { qty: wl?.qty ?? "", value: wl?.inputValue ?? "" },
      };
    }),
  );
  const [receipts, setReceipts] = useState<Record<number, string>>(() => Object.fromEntries(accounts.map((a) => [a.id, recIn.find((r) => r.accountId === a.id)?.amount ?? ""])));
  const [credits, setCredits] = useState<{ key: number; partyId: number | ""; amount: string }[]>(() => credIn.map((c, i) => ({ key: i, ...c })));
  const [holiday, setHoliday] = useState(holidayIn);
  const [note, setNote] = useState(noteIn);
  const [addPid, setAddPid] = useState<number | "">("");
  const [adding, setAdding] = useState(false);
  const [onlyActive, setOnlyActive] = useState(false);
  const [open, setOpen] = useState<number | null>(null); // the item being typed on a phone

  const setRow = (pid: number, p: Partial<RowState>) => setRows((rs) => rs.map((r) => (r.productId === pid ? { ...r, ...p } : r)));

  const calc = useMemo(
    () =>
      rows.map((r) => {
        const avail = r.openingQty + r.inQty;
        const ch = (c: Ch) => {
          const q = num(c.qty);
          const cost = r2(q * r.avgCost);
          const sales = q > 0 && c.value.trim() !== "" ? salesOf(r.mode, num(c.value), cost) : 0;
          return { q, cost, sales, profit: r2(sales - cost) };
        };
        const a = ch(r.retail);
        const b = ch(r.wholesale);
        const sold = a.q + b.q;
        const cost = a.cost + b.cost;
        const sales = a.sales + b.sales;
        const closingQty = Math.round((avail + r.adjQty - sold) * 1000) / 1000;
        const closingValue = closingQty === 0 ? 0 : r2(r.openingValue + r.inValue + r.adjQty * r.avgCost - cost);
        return { avail, sold, cost, sales, profit: r2(sales - cost), closingQty, closingValue, retail: a, wholesale: b };
      }),
    [rows],
  );
  const tot = calc.reduce(
    (t, c) => ({
      sales: t.sales + c.sales,
      cost: t.cost + c.cost,
      profit: t.profit + c.profit,
      rs: t.rs + c.retail.sales,
      rp: t.rp + c.retail.profit,
      ws: t.ws + c.wholesale.sales,
      wp: t.wp + c.wholesale.profit,
      value: t.value + c.closingValue,
    }),
    { sales: 0, cost: 0, profit: 0, rs: 0, rp: 0, ws: 0, wp: 0, value: 0 },
  );
  const received = r2(Object.values(receipts).reduce((a, v) => a + num(v), 0));
  const credit = r2(credits.reduce((a, c) => a + num(c.amount), 0));
  const diff = r2(r2(tot.sales) - received - credit);
  const pct = (p: number, b: number) => (b ? ((p / b) * 100).toFixed(1) + "%" : "–");

  const outLines = rows.flatMap((r) =>
    (["RETAIL", "WHOLESALE"] as const)
      .map((ch) => ({ c: ch === "RETAIL" ? r.retail : r.wholesale, ch }))
      .filter(({ c }) => num(c.qty) > 0)
      .map(({ c, ch }) => ({ productId: r.productId, groupId: r.groupId, channel: ch, qty: c.qty, inputMode: r.mode, inputValue: c.value || "0" })),
  );
  const payload = JSON.stringify({
    date,
    holiday,
    note,
    lines: outLines,
    receipts: Object.entries(receipts).map(([accountId, amount]) => ({ accountId: Number(accountId), amount: amount || "0" })),
    credits: credits.filter((c) => c.partyId !== "").map((c) => ({ partyId: c.partyId, amount: c.amount })),
  });

  const missing = products.filter((p) => !rows.some((r) => r.productId === p.id));
  const groupName = (id: number | null) => groups.find((g) => g.id === id)?.name ?? "No group";
  const term = search.toLowerCase().trim();
  const shown = rows
    .map((r, i) => ({ r, c: calc[i] }))
    .filter(({ r, c }) => (!onlyActive || c.sold > 0 || r.inQty > 0) && (groupF === "" || r.groupId === groupF) && (!term || r.productName.toLowerCase().includes(term)))
    .sort((a, b) => groupName(a.r.groupId).localeCompare(groupName(b.r.groupId)) || a.r.productName.localeCompare(b.r.productName));
  const groupSales = new Map<number | null, number>();
  rows.forEach((r, i) => groupSales.set(r.groupId, (groupSales.get(r.groupId) ?? 0) + calc[i].sales));
  const groupsHere = [...new Set(rows.map((r) => r.groupId))].sort((a, b) => groupName(a).localeCompare(groupName(b)));
  const firstAcc = accounts[0]?.id;
  // the method all rows share, if they do
  const mode = rows.every((r) => r.mode === rows[0]?.mode) ? (rows[0]?.mode ?? defaultMode) : "";
  const short = (m: Mode) => MODES.find((x) => x.m === m)!.short;
  const valueHint = (m: Mode) => (m.endsWith("PCT") ? "%" : "₹");

  const cell = "h-10 rounded-lg border border-[#d8dde5] bg-white px-2 text-right num outline-none transition-colors placeholder:text-[#c3c9d4] focus:border-navy focus:ring-3 focus:ring-navy/12";
  const sel = "h-10 rounded-lg border border-line bg-white px-2 text-sm outline-none focus:border-navy";
  const field = (r: RowState, ch: "retail" | "wholesale", k: "qty" | "value", cls: string) => (
    <input
      aria-label={`${r.productName}: ${ch} ${k === "qty" ? "quantity" : short(r.mode)}`}
      inputMode="decimal"
      placeholder={k === "qty" ? "Qty" : valueHint(r.mode)}
      value={r[ch][k]}
      onChange={(e) => setRow(r.productId, { [ch]: { ...r[ch], [k]: e.target.value } })}
      className={`${cell} ${cls}`}
    />
  );
  const methodSelect = (r: RowState, cls: string) => (
    <select aria-label={`${r.productName}: value typed as`} value={r.mode} onChange={(e) => setRow(r.productId, { mode: e.target.value as Mode })} className={`${sel} ${cls}`}>
      {MODES.map((m) => (
        <option key={m.m} value={m.m}>{m.short}</option>
      ))}
    </select>
  );
  const stockLine = (r: RowState, avail: number) =>
    [
      r.inQty ? `${fq(r.openingQty)} + ${fq(r.inQty)} bought (₹${f2(r.inValue)}) = ${fq(avail)} ${r.unit}` : `${fq(avail)} ${r.unit}`,
      r.adjQty !== 0 ? `adjusted ${fq(r.adjQty)}` : "",
      `cost ₹${f2(r.avgCost)}`,
    ].filter(Boolean).join(" · ");
  const newGroup = (i: number) => i === 0 || shown[i - 1].r.groupId !== shown[i].r.groupId;
  const groupHead = (g: number | null) => (
    <div className="flex items-center justify-between gap-3 text-[12.5px]">
      <span className={`font-semibold ${g === null ? "text-bad" : "text-mute"}`}>{groupName(g)}</span>
      {(groupSales.get(g) ?? 0) > 0 && <span className="num text-mute">Sales ₹{f2(groupSales.get(g) ?? 0)}</span>}
    </div>
  );

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="data" value={payload} />
      <FormMessage state={state} />

      <Stats cols={5}>
        <Stat bare label="Sales" value={"₹" + f2(tot.sales)} tone="sale" sub={`Cost ₹${f2(tot.cost)}`} />
        <Stat bare label="Retail" value={"₹" + f2(tot.rs)} sub={`Profit ₹${f2(tot.rp)}`} />
        <Stat bare label="Wholesale" value={"₹" + f2(tot.ws)} sub={`Profit ₹${f2(tot.wp)}`} />
        <Stat bare label="Gross profit" value={"₹" + f2(tot.profit)} tone={tot.profit < 0 ? "bad" : "good"} sub={<span className="whitespace-normal">Margin {pct(tot.profit, tot.sales)} · <span className="inline-block">Markup {pct(tot.profit, tot.cost)}</span></span>} />
        <Stat bare label="Closing stock value" value={"₹" + f2(tot.value)} />
      </Stats>

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <h2 className="text-[15px] font-semibold">Items sold</h2>
          <label className="flex items-center gap-2 text-sm text-mute">
            Value typed as
            <select className={`${sel} text-ink`} value={mode} onChange={(e) => e.target.value && setRows((rs) => rs.map((r) => ({ ...r, mode: e.target.value as Mode })))}>
              {mode === "" && <option value="">Mixed</option>}
              {MODES.map((m) => (
                <option key={m.m} value={m.m}>{m.label}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="mb-3 grid grid-cols-2 gap-2 lg:flex lg:items-center">
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find item…" aria-label="Find item" className={`${inputCls} col-span-2 lg:w-64!`} />
          <select aria-label="Group" value={groupF === null ? "none" : groupF} onChange={(e) => setGroupF(e.target.value === "" ? "" : e.target.value === "none" ? null : Number(e.target.value))} className={`${inputCls} lg:w-48!`}>
            <option value="">All groups</option>
            {groupsHere.map((g) => (
              <option key={g ?? "none"} value={g ?? "none"}>{groupName(g)}</option>
            ))}
          </select>
          <div className={`${segWrap} lg:ml-auto [&>*]:flex-1 max-sm:[&>*]:px-2`}>
            <button type="button" aria-pressed={!onlyActive} onClick={() => setOnlyActive(false)} className={segBtn(!onlyActive)}>All</button>
            <button type="button" aria-pressed={onlyActive} onClick={() => setOnlyActive(true)} className={`${segBtn(onlyActive)} whitespace-nowrap`}>Sold or bought</button>
          </div>
        </div>

        {shown.length === 0 ? (
          <Empty>{rows.length === 0 ? "No items in stock on this day." : "No items match."}</Empty>
        ) : (
          <>
            {/* wide screens: one line per item */}
            <div className="hidden overflow-hidden rounded-xl border border-line bg-white xl:block">
              <table className="w-full border-collapse text-sm">
                <thead className="border-b border-line bg-[#fafbfc] text-left text-[12px] text-mute">
                  <tr className="[&>th]:px-2 [&>th]:py-2.5 [&>th:first-child]:pl-4 [&>th:last-child]:pr-4">
                    <th>Item</th>
                    <th>Retail</th>
                    <th>Wholesale</th>
                    <th>Typed as</th>
                    <th className="text-right">Sales</th>
                    <th className="text-right">Profit</th>
                    <th className="text-right">Closing stock</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map(({ r, c }, i) => {
                    const bad = c.closingQty < 0;
                    return (
                      <Fragment key={r.productId}>
                        {newGroup(i) && (
                          <tr className="border-t border-line bg-[#fafbfc] first:border-t-0">
                            <td colSpan={7} className="px-4 py-1.5">{groupHead(r.groupId)}</td>
                          </tr>
                        )}
                        <tr className={`border-t border-line [&>td]:px-2 [&>td]:py-2 [&>td:first-child]:pl-4 [&>td:last-child]:pr-4 ${bad ? "bg-red-50" : ""}`}>
                          <td>
                            <div className="font-medium">{r.productName}</div>
                            <div className="text-[12.5px] text-mute" title={`Average cost ₹${r.avgCost.toFixed(4)}`}>{stockLine(r, c.avail)}</div>
                          </td>
                          <td className="w-[178px]"><div className="flex gap-1.5">{field(r, "retail", "qty", "w-[68px]")}{field(r, "retail", "value", "w-[88px]")}</div></td>
                          <td className="w-[178px]"><div className="flex gap-1.5">{field(r, "wholesale", "qty", "w-[68px]")}{field(r, "wholesale", "value", "w-[88px]")}</div></td>
                          <td className="w-[126px]">{methodSelect(r, "w-[110px]")}</td>
                          <td className="num w-[104px] text-right">
                            {c.sales ? <><div className="font-medium">{f2(c.sales)}</div><div className="text-[12.5px] text-mute">cost {f2(c.cost)}</div></> : <span className="text-[#c3c9d4]">–</span>}
                          </td>
                          <td className="num w-[92px] text-right">
                            {c.sales ? <><div className={`font-medium ${c.profit < 0 ? "text-bad" : "text-good"}`}>{f2(c.profit)}</div><div className="text-[12.5px] text-mute">{pct(c.profit, c.sales)}</div></> : <span className="text-[#c3c9d4]">–</span>}
                          </td>
                          <td className="num w-[116px] text-right">
                            <div className={`font-medium ${bad ? "text-danger" : ""}`}>{bad ? `Short ${fq(-c.closingQty)}` : fq(c.closingQty)}</div>
                            <div className="text-[12.5px] text-mute">₹{f2(c.closingValue)}</div>
                          </td>
                        </tr>
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* phones and tablets: a plain list; tap an item to type its sale */}
            <ul className="overflow-hidden rounded-xl border border-line bg-white xl:hidden">
              {shown.map(({ r, c }, i) => {
                const bad = c.closingQty < 0;
                const on = open === r.productId;
                return (
                  <Fragment key={r.productId}>
                    {newGroup(i) && <li className={`bg-[#fafbfc] px-4 py-1.5 ${i ? "border-t border-line" : ""}`}>{groupHead(r.groupId)}</li>}
                    <li className={`border-t border-line ${bad ? "bg-red-50" : ""}`}>
                      <button type="button" aria-expanded={on} onClick={() => setOpen(on ? null : r.productId)} className="flex w-full items-center gap-3 px-4 py-3 text-left">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-medium">{r.productName}</span>
                          <span className={`block truncate text-[12.5px] ${bad ? "font-medium text-danger" : "text-mute"}`}>
                            {bad ? `Short ${fq(-c.closingQty)} ${r.unit}` : c.sold > 0 ? `Sold ${fq(c.sold)} · ${fq(c.closingQty)} ${r.unit} left` : `${fq(c.closingQty)} ${r.unit} in stock`}
                          </span>
                        </span>
                        {c.sold > 0 && (
                          <span className="num shrink-0 text-right">
                            <span className="block text-[15px] font-semibold">₹{f2(c.sales)}</span>
                            <span className={`block text-[12.5px] ${c.profit < 0 ? "text-bad" : "text-good"}`}>Profit ₹{f2(c.profit)}</span>
                          </span>
                        )}
                        <Icon name="chevron" className={`size-4 shrink-0 text-[#98a2b3] transition-transform ${on ? "-rotate-90" : "rotate-90"}`} />
                      </button>
                      {on && (
                        <div className="px-4 pb-4">
                          <div className="mb-3 text-[12.5px] text-mute">{stockLine(r, c.avail)}</div>
                          <div className="grid grid-cols-[auto_minmax(0,2fr)_minmax(0,3fr)] items-center gap-x-3 gap-y-2 text-sm">
                            <span className="text-mute">Typed as</span>
                            {methodSelect(r, "col-span-2 h-11 w-full")}
                            <span className="text-mute">Retail</span>
                            {field(r, "retail", "qty", "h-11 w-full")}
                            {field(r, "retail", "value", "h-11 w-full")}
                            <span className="text-mute">Wholesale</span>
                            {field(r, "wholesale", "qty", "h-11 w-full")}
                            {field(r, "wholesale", "value", "h-11 w-full")}
                          </div>
                          {c.sold > 0 && <div className="num mt-3 text-[12.5px] text-mute">Cost ₹{f2(c.cost)} · Margin {pct(c.profit, c.sales)} · Stock left ₹{f2(c.closingValue)}</div>}
                        </div>
                      )}
                    </li>
                  </Fragment>
                );
              })}
            </ul>
          </>
        )}

        {missing.length > 0 &&
          (adding ? (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <div className="w-full sm:w-[28rem]">
                <ProductPicker products={missing} value={addPid} onChange={setAddPid} groups={groups} />
              </div>
              <button
                type="button"
                className={btnGhost}
                disabled={addPid === ""}
                onClick={() => {
                  const p = findProduct(products, addPid);
                  if (!p) return;
                  setRows((rs) => [
                    ...rs,
                    { productId: p.id, groupId: p.groupId, productName: p.name, unit: p.unit, openingQty: 0, openingValue: 0, inQty: 0, inValue: 0, avgCost: 0, adjQty: 0, mode: defaultMode, retail: { qty: "", value: "" }, wholesale: { qty: "", value: "" } },
                  ]);
                  // make sure the new item is on screen, ready to type in
                  setGroupF("");
                  setSearch("");
                  setOnlyActive(false);
                  setOpen(p.id);
                  setAddPid("");
                  setAdding(false);
                }}
              >
                Add item
              </button>
              <button type="button" className={`${btnGhost} border-transparent! bg-transparent! text-mute!`} onClick={() => setAdding(false)}>Cancel</button>
            </div>
          ) : (
            <button type="button" className="mt-2 inline-flex min-h-10 items-center gap-1.5 text-sm font-semibold text-navy" onClick={() => setAdding(true)}>
              <Icon name="plus" className="size-4" strokeWidth={2.2} /> Add an item with no stock
            </button>
          ))}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Money received" right={<span className="num text-sm font-semibold">₹{f2(received)}</span>}>
          <div className="space-y-2">
            {accounts.map((a) => (
              <label key={a.id} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate">{a.name}</span>
                <input inputMode="decimal" placeholder="0" value={receipts[a.id] ?? ""} onChange={(e) => setReceipts((r) => ({ ...r, [a.id]: e.target.value }))} className={`${cell} h-11 w-40 shrink-0 px-3`} />
              </label>
            ))}
          </div>
          {diff > 0 && firstAcc && (
            <button type="button" className="mt-2 min-h-10 text-sm font-semibold text-navy" onClick={() => setReceipts((r) => ({ ...r, [firstAcc]: String(r2(num(r[firstAcc] ?? "") + diff)) }))}>
              Put the remaining ₹{f2(diff)} in {accounts[0].name}
            </button>
          )}
        </Section>
        <Section title="Wholesale on credit" right={<span className="num text-sm font-semibold">₹{f2(credit)}</span>}>
          {credits.length === 0 && <p className="mb-1 text-sm text-mute">Goods given on credit are added to the party&apos;s account.</p>}
          <div className="space-y-2">
            {credits.map((c) => (
              <div key={c.key} className="flex items-center gap-2">
                <SearchSelect
                  className="min-w-0 flex-1"
                  options={customers}
                  value={c.partyId}
                  onChange={(id) => setCredits((cs) => cs.map((x) => (x.key === c.key ? { ...x, partyId: id } : x)))}
                  placeholder="Party…"
                  ariaLabel="Party"
                  add={{ kind: "customer", label: "party" }}
                />
                <input inputMode="decimal" aria-label="Credit amount" value={c.amount} placeholder="Amount" onChange={(e) => setCredits((cs) => cs.map((x) => (x.key === c.key ? { ...x, amount: e.target.value } : x)))} className={`${cell} h-11 w-28 shrink-0 px-3`} />
                <button type="button" aria-label="Remove" onClick={() => setCredits((cs) => cs.filter((x) => x.key !== c.key))} className="flex size-9 shrink-0 items-center justify-center rounded-lg text-mute hover:bg-bg hover:text-ink">
                  <Icon name="close" className="size-4" />
                </button>
              </div>
            ))}
          </div>
          <button type="button" className="mt-2 inline-flex min-h-10 items-center gap-1.5 text-sm font-semibold text-navy" onClick={() => setCredits((cs) => [...cs, { key: Date.now(), partyId: "", amount: "" }])}>
            <Icon name="plus" className="size-4" strokeWidth={2.2} /> Add party
          </button>
        </Section>
      </div>

      <Section>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-5">
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note for the day (optional)" aria-label="Note for the day" className={inputCls} />
          <label className="flex min-h-10 shrink-0 items-center gap-2.5 text-sm">
            <input type="checkbox" checked={holiday} onChange={(e) => setHoliday(e.target.checked)} className="size-4 accent-navy" /> Shop closed (holiday / leave)
          </label>
        </div>
      </Section>

      {/* stays on screen; on phones it sits just above the bottom menu */}
      <div className="no-print sticky bottom-[calc(4rem+env(safe-area-inset-bottom,0px))] z-20 -mx-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-t border-line bg-white px-4 py-3 md:bottom-0 md:mx-0 md:rounded-t-xl md:border md:px-5">
        <div className="min-w-0 text-sm">
          <div className={`font-semibold ${Math.abs(diff) >= 0.01 ? "text-bad" : tot.sales ? "text-good" : "text-mute"}`}>
            {diff >= 0.01 ? `₹${f2(diff)} still to account for` : diff <= -0.01 ? `₹${f2(-diff)} more than the sales` : tot.sales ? "Sales and money match" : "No sales entered"}
          </div>
          <div className="num whitespace-normal! text-[12.5px] text-mute">Sales ₹{f2(tot.sales)} · Received ₹{f2(received)} · Credit ₹{f2(credit)}</div>
        </div>
        <div className="flex w-full gap-2 sm:w-auto [&>*]:flex-1">
          <Submit busy={busy} className={`${btnGhost} min-h-11`} name="intent" value="save">Save draft</Submit>
          <Submit busy={busy} className={`${btnPrimary} min-h-11`} name="intent" value="close">Close day</Submit>
        </div>
      </div>
    </form>
  );
}
