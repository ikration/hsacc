"use client";
import { useActionState, useMemo, useState } from "react";
import { saveClosing } from "@/lib/actions";
import { FormMessage, Submit, useKeepForm } from "./forms";
import { inputCls, btnGhost, btnBrand } from "./ui";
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
  const [groupF, setGroupF] = useState<number | "">("");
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
  const [onlyActive, setOnlyActive] = useState(false);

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
  const cellIn = "min-h-9 w-20 rounded-lg border border-line bg-white px-2 py-1 text-right outline-none focus:border-navy focus:ring-2 focus:ring-navy/15";
  const selCls = "min-h-9 rounded-lg border border-line bg-white px-1.5 py-1 text-[13px] outline-none focus:border-navy";
  const firstAcc = accounts[0]?.id;

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="data" value={payload} />
      <FormMessage state={state} />

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
        <Box label="Sales" value={"₹" + f2(tot.sales)} sub={`Retail ₹${f2(tot.rs)} · Wholesale ₹${f2(tot.ws)}`} tint />
        <Box label="Cost of sales" value={"₹" + f2(tot.cost)} />
        <Box label="Gross profit" value={"₹" + f2(tot.profit)} sub={`Margin ${pct(tot.profit, tot.sales)} · Markup ${pct(tot.profit, tot.cost)}`} tint />
        <Box label="Profit retail / wholesale" value={`₹${f2(tot.rp)}`} sub={`Wholesale ₹${f2(tot.wp)}`} />
        <Box label="Closing stock value" value={"₹" + f2(tot.value)} />
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" onClick={() => setGroupF("")} className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${groupF === "" ? "border-navy bg-navy text-white" : "border-line bg-white"}`}>All groups</button>
        {groupsHere.map((g) => (
          <button key={g ?? 0} type="button" onClick={() => setGroupF(g ?? "")} className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${groupF === g ? "border-navy bg-navy text-white" : "border-line bg-white"} ${g === null ? "text-bad" : ""}`}>
            {groupName(g)}{(groupSales.get(g) ?? 0) > 0 && <span className="ml-1 font-normal opacity-80">₹{f2(groupSales.get(g) ?? 0)}</span>}
          </button>
        ))}
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find item…" className={`${inputCls} sm:ml-auto sm:w-44!`} />
      </div>

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="text-mute">Grey = calculated. Type sold qty and value in the white boxes.</span>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={onlyActive} onChange={(e) => setOnlyActive(e.target.checked)} className="h-4 w-4" /> Only rows with activity
        </label>
        <label className="flex items-center gap-2">
          Set all rows to
          <select
            className={selCls}
            value=""
            onChange={(e) => e.target.value && setRows((rs) => rs.map((r) => ({ ...r, mode: e.target.value as Mode })))}
          >
            <option value="">method…</option>
            {MODES.map((m) => (
              <option key={m.m} value={m.m}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="hidden overflow-x-auto rounded-xl border border-line bg-white md:block">
        <table className="w-full min-w-[1250px] border-collapse text-[13px]">
          <thead className="text-left text-mute">
            <tr className="[&>th]:px-2 [&>th]:py-2 [&>th]:font-medium">
              <th>Product</th>
              <th className="text-right">Opening</th>
              <th className="text-right">Purchased</th>
              <th className="text-right">Purch. amt</th>
              <th className="text-right">Available</th>
              <th className="text-right">Avg cost</th>
              <th>Method</th>
              <th className="text-right">Retail qty</th>
              <th className="text-right">Retail value</th>
              <th className="text-right">Whsl qty</th>
              <th className="text-right">Whsl value</th>
              <th className="text-right">Sales</th>
              <th className="text-right">Cost</th>
              <th className="text-right">Profit</th>
              <th className="text-right">Margin</th>
              <th className="text-right">Closing</th>
              <th className="text-right">Closing value</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(({ r, c }) => {
              const g = "bg-tint/60 px-2 py-1.5 text-right num";
              const bad = c.closingQty < 0;
              return (
                <tr key={r.productId} className={`border-t border-line ${bad ? "bg-red-50" : ""}`}>
                  <td className="min-w-[160px] px-2 py-1.5 font-medium" title={groupName(r.groupId)}>
                    {r.productName} <span className="text-mute">{r.unit}</span>
                    {r.adjQty !== 0 && <div className="text-xs text-mute">adjusted {fq(r.adjQty)}</div>}
                  </td>
                  <td className={g}>{fq(r.openingQty)}</td>
                  <td className={g}>{r.inQty ? fq(r.inQty) : ""}</td>
                  <td className={g}>{r.inValue ? f2(r.inValue) : ""}</td>
                  <td className={g}>{fq(c.avail)}</td>
                  <td className={g}>{r.avgCost.toFixed(4)}</td>
                  <td className="px-2 py-1.5">
                    <select aria-label="Method" value={r.mode} onChange={(e) => setRow(r.productId, { mode: e.target.value as Mode })} className={`${selCls} w-[112px]`}>
                      {MODES.map((m) => (
                        <option key={m.m} value={m.m}>
                          {m.short}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-1 py-1.5 text-right">
                    <input aria-label="Retail qty" inputMode="decimal" value={r.retail.qty} onChange={(e) => setRow(r.productId, { retail: { ...r.retail, qty: e.target.value } })} className={cellIn} />
                  </td>
                  <td className="px-1 py-1.5 text-right">
                    <input aria-label="Retail value" inputMode="decimal" value={r.retail.value} onChange={(e) => setRow(r.productId, { retail: { ...r.retail, value: e.target.value } })} className={cellIn} />
                  </td>
                  <td className="px-1 py-1.5 text-right">
                    <input aria-label="Wholesale qty" inputMode="decimal" value={r.wholesale.qty} onChange={(e) => setRow(r.productId, { wholesale: { ...r.wholesale, qty: e.target.value } })} className={cellIn} />
                  </td>
                  <td className="px-1 py-1.5 text-right">
                    <input aria-label="Wholesale value" inputMode="decimal" value={r.wholesale.value} onChange={(e) => setRow(r.productId, { wholesale: { ...r.wholesale, value: e.target.value } })} className={cellIn} />
                  </td>
                  <td className={g}>{c.sales ? f2(c.sales) : ""}</td>
                  <td className={g}>{c.cost ? f2(c.cost) : ""}</td>
                  <td className={`${g} ${c.profit < 0 ? "text-bad" : ""}`}>{c.sales ? f2(c.profit) : ""}</td>
                  <td className={g}>{c.sales ? pct(c.profit, c.sales) : ""}</td>
                  <td className={`${g} ${bad ? "font-semibold text-bad" : ""}`}>{bad ? `short ${fq(-c.closingQty)}` : fq(c.closingQty)}</td>
                  <td className={g}>{f2(c.closingValue)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>


      {/* Phone: one card per product */}
      <div className="space-y-2 md:hidden">
        {shown.map(({ r, c }) => {
          const bad = c.closingQty < 0;
          const inp = "min-h-11 w-full rounded-lg border border-line bg-white px-2 text-right";
          return (
            <div key={r.productId} className={`rounded-xl border p-3 ${bad ? "border-red-200 bg-red-50" : "border-line bg-white"}`}>
              <div className="flex items-baseline justify-between gap-2">
                <div className="font-semibold">{r.productName} <span className="font-normal text-mute">{r.unit}</span></div>
                <select aria-label="Method" value={r.mode} onChange={(e) => setRow(r.productId, { mode: e.target.value as Mode })} className={`${selCls} w-[112px]`}>
                  {MODES.map((m) => (
                    <option key={m.m} value={m.m}>{m.short}</option>
                  ))}
                </select>
              </div>
              <div className="num mt-1 text-[13px] text-mute">
                Open {fq(r.openingQty)}{r.inQty ? ` + bought ${fq(r.inQty)} = ${fq(c.avail)}` : ""} · avg cost {f2(r.avgCost)}
              </div>
              <div className="mt-2 grid grid-cols-4 gap-1.5 text-[12px] text-mute">
                <label>Retail qty<input inputMode="decimal" value={r.retail.qty} onChange={(e) => setRow(r.productId, { retail: { ...r.retail, qty: e.target.value } })} className={inp} /></label>
                <label>Retail {MODES.find((m) => m.m === r.mode)!.short}<input inputMode="decimal" value={r.retail.value} onChange={(e) => setRow(r.productId, { retail: { ...r.retail, value: e.target.value } })} className={inp} /></label>
                <label>Whsl qty<input inputMode="decimal" value={r.wholesale.qty} onChange={(e) => setRow(r.productId, { wholesale: { ...r.wholesale, qty: e.target.value } })} className={inp} /></label>
                <label>Whsl {MODES.find((m) => m.m === r.mode)!.short}<input inputMode="decimal" value={r.wholesale.value} onChange={(e) => setRow(r.productId, { wholesale: { ...r.wholesale, value: e.target.value } })} className={inp} /></label>
              </div>
              {(c.sold > 0 || bad) && (
                <div className="num mt-2 flex flex-wrap gap-x-3 text-[13px]">
                  <span>Sales ₹{f2(c.sales)}</span>
                  <span className={c.profit < 0 ? "text-bad" : "text-good"}>Profit ₹{f2(c.profit)} ({pct(c.profit, c.sales)})</span>
                  <span className={bad ? "font-semibold text-bad" : "text-mute"}>{bad ? `Short ${fq(-c.closingQty)}` : `Left ${fq(c.closingQty)}`}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {missing.length > 0 && (
        <div className="flex flex-wrap items-end gap-2">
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
              setAddPid("");
            }}
          >
            + Add product with no stock
          </button>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-line bg-white p-3">
          <div className="mb-2 font-semibold">Money received today for these sales</div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {accounts.map((a) => (
              <label key={a.id} className="text-[13px] text-mute">
                {a.name}
                <input inputMode="decimal" value={receipts[a.id] ?? ""} onChange={(e) => setReceipts((r) => ({ ...r, [a.id]: e.target.value }))} className={`${inputCls} mt-1 text-right`} />
              </label>
            ))}
          </div>
          {diff > 0 && firstAcc && (
            <button type="button" className={`${btnGhost} mt-2`} onClick={() => setReceipts((r) => ({ ...r, [firstAcc]: String(r2(num(r[firstAcc] ?? "") + diff)) }))}>
              Put remaining ₹{f2(diff)} in {accounts[0].name}
            </button>
          )}
        </div>
        <div className="rounded-xl border border-line bg-white p-3">
          <div className="mb-2 font-semibold">Wholesale on credit (goes on the customer&apos;s account)</div>
          {credits.map((c) => (
            <div key={c.key} className="mb-2 flex gap-2">
              <SearchSelect
                className="min-w-0 flex-1"
                options={customers}
                value={c.partyId}
                onChange={(id) => setCredits((cs) => cs.map((x) => (x.key === c.key ? { ...x, partyId: id } : x)))}
                placeholder="Customer…"
                ariaLabel="Customer"
                add={{ kind: "customer", label: "customer" }}
              />
              <input inputMode="decimal" value={c.amount} placeholder="Amount" onChange={(e) => setCredits((cs) => cs.map((x) => (x.key === c.key ? { ...x, amount: e.target.value } : x)))} className={`${inputCls} w-32! text-right`} />
              <button type="button" aria-label="Remove" onClick={() => setCredits((cs) => cs.filter((x) => x.key !== c.key))} className="px-2 text-mute">
                ×
              </button>
            </div>
          ))}
          <button type="button" className={btnGhost} onClick={() => setCredits((cs) => [...cs, { key: Date.now(), partyId: "", amount: "" }])}>
            + Customer credit
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={holiday} onChange={(e) => setHoliday(e.target.checked)} className="h-4 w-4" /> Shop closed (holiday / leave)
        </label>
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note for the day" className={`${inputCls} max-w-md`} />
      </div>

      <div className="sticky bottom-24 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-white p-3 shadow-sm md:bottom-2">
        <div className="text-sm">
          Sales ₹{f2(tot.sales)} = received ₹{f2(received)} + credit ₹{f2(credit)}
          {Math.abs(diff) >= 0.01 ? <span className="ml-2 font-semibold text-bad">Difference ₹{f2(diff)}</span> : <span className="ml-2 font-semibold text-good">Balanced</span>}
        </div>
        <div className="flex gap-2">
          <Submit busy={busy} className={btnGhost} name="intent" value="save">
            Save draft
          </Submit>
          <Submit busy={busy} className={btnBrand} name="intent" value="close">
            Close day
          </Submit>
        </div>
      </div>
    </form>
  );
}

function Box({ label, value, sub, tint }: { label: string; value: string; sub?: string; tint?: boolean }) {
  return (
    <div className={`rounded-xl border p-3 ${tint ? "border-transparent bg-tint" : "border-line bg-white"}`}>
      <div className="text-[13px] text-mute">{label}</div>
      <div className="num text-base font-semibold sm:text-lg">{value}</div>
      {sub && <div className="text-[12px] text-mute">{sub}</div>}
    </div>
  );
}
