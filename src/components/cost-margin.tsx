"use client";
// "Cost & Margin (optional)" on a sale line: cost price, profit and margin % boxes that fill each
// other in as one is typed. Folded by default so a sale needs no extra taps; it stays open for the
// next lines once opened. Nothing here is required: a line without it is saved as Cost pending.
import { useEffect, useState } from "react";
import { costBoxes, hasQty, lineCost, lineFigures, switchPer, type CostBasis, type CostInput, type SaleTotals } from "@/lib/margin";
import { inputCls, segWrap, segBtn } from "./ui";
import { Icon } from "./icons";

const fmt = (x: number) => x.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const OPEN_KEY = "hs_cost_open";

/** Remembers whether the section was left open, so the next line opens the same way. */
export function useCostOpen(initial: boolean) {
  const [open, setOpen] = useState(initial);
  useEffect(() => {
    try {
      if (localStorage.getItem(OPEN_KEY) === "1") setOpen(true);
    } catch {
      /* storage blocked: starts folded */
    }
  }, []);
  const set = (v: boolean) => {
    setOpen(v);
    try {
      localStorage.setItem(OPEN_KEY, v ? "1" : "0");
    } catch {
      /* ignore */
    }
  };
  return [open, set] as const;
}

/** One-line status of a line's cost for lists: "Profit ₹120.00 · 12.0%" or "Cost pending". */
export function CostStatus({ sales, cost }: { sales: number; cost: number | null }) {
  const f = lineFigures(sales, cost);
  if (f.pending) return <span className="font-medium text-amber-700">Cost pending</span>;
  return <span className={f.profit! < 0 ? "text-bad" : "text-good"}>Profit ₹{fmt(f.profit!)}{f.marginPct !== null ? ` · ${f.marginPct.toFixed(1)}%` : ""}</span>;
}

export function CostMarginFields({ sales, qty, unit, value, onChange, open, onToggle }: { sales: number; qty: number | null; unit?: string; value: CostInput; onChange: (c: CostInput) => void; open: boolean; onToggle: (v: boolean) => void }) {
  const cost = lineCost(sales, qty, value);
  const f = lineFigures(sales, cost);
  const boxes = costBoxes(sales, qty, value);
  const perUnit = value.per === "unit" && hasQty(qty);
  const u = unit?.trim() || "unit";
  const set = (basis: CostBasis, v: string) => onChange({ ...value, basis, value: v });
  const box = (basis: CostBasis, label: string, suffix: string) => (
    <label className="block min-w-0">
      <span className="mb-1 block truncate text-[12.5px] font-medium text-mute">{label}</span>
      <span className="relative block">
        <input
          inputMode="decimal"
          aria-label={label}
          value={boxes[basis]}
          onChange={(e) => set(basis, e.target.value)}
          placeholder="–"
          className={`${inputCls} num pr-8 text-right ${value.basis === basis && value.value.trim() ? "border-navy/60" : ""}`}
        />
        <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[13px] text-mute">{suffix}</span>
      </span>
    </label>
  );
  return (
    <div className="overflow-hidden rounded-xl border border-line">
      <button type="button" onClick={() => onToggle(!open)} aria-expanded={open} className="flex min-h-12 w-full items-center gap-2 bg-bg/60 px-3.5 text-left">
        <Icon name="chevron" className={`size-4 shrink-0 text-mute transition-transform ${open ? "rotate-90" : ""}`} />
        <span className="flex-1 text-[14px] font-semibold">Cost &amp; Margin <span className="font-normal text-mute">(optional)</span></span>
        <span className="num text-[13px]">{sales > 0 ? <CostStatus sales={sales} cost={cost} /> : null}</span>
      </button>
      {open && (
        <div className="space-y-3 border-t border-line p-3.5">
          {hasQty(qty) && (
            <div className={segWrap} role="radiogroup" aria-label="Cost and profit typed">
              <button type="button" role="radio" aria-checked={perUnit} className={`${segBtn(perUnit)} min-h-8! px-2.5! text-[13px]`} onClick={() => onChange(switchPer(sales, qty, value, "unit"))}>Per {u}</button>
              <button type="button" role="radio" aria-checked={!perUnit} className={`${segBtn(!perUnit)} min-h-8! px-2.5! text-[13px]`} onClick={() => onChange(switchPer(sales, qty, value, "line"))}>Line total</button>
            </div>
          )}
          <div className="grid grid-cols-3 gap-2">
            {box("cost", perUnit ? `Cost price / ${u}` : "Cost (line)", "₹")}
            {box("profit", perUnit ? `Profit / ${u}` : "Profit (line)", "₹")}
            {box("pct", "Margin", "%")}
          </div>
          <div className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg px-3 py-2 text-[13px] ${f.pending ? "bg-amber-50 text-amber-800" : f.profit! < 0 ? "bg-red-50 text-bad" : "bg-green-50 text-good"}`}>
            {f.pending ? (
              <span>Type any one box. Left empty, this line is saved as <b>Cost pending</b> and kept out of profit.</span>
            ) : (
              <>
                <span className="num">Line cost ₹{fmt(f.cost!)}</span>
                <span className="num font-semibold">{f.profit! < 0 ? "Loss" : "Profit"} ₹{fmt(Math.abs(f.profit!))}{f.marginPct !== null ? ` · ${f.marginPct.toFixed(1)}%` : ""}</span>
              </>
            )}
          </div>
          {cost !== null && cost < 0 && <p className="text-[12.5px] text-bad">Cost can&apos;t be below zero. Check the margin.</p>}
          {value.value.trim() && (
            <button type="button" className="text-[13px] font-semibold text-navy" onClick={() => onChange({ ...value, value: "" })}>Clear cost</button>
          )}
        </div>
      )}
    </div>
  );
}

/** Bottom-of-form summary: total sales, cost entered, profit and margin %, with pending lines kept apart. */
export function SaleProfitSummary({ t }: { t: SaleTotals }) {
  if (!t.totalSales) return null;
  const cell = (label: string, v: string, tone = "") => (
    <div className="min-w-0">
      <div className="text-[12px] text-mute">{label}</div>
      <div className={`num truncate text-[16px] font-semibold ${tone}`}>{v}</div>
    </div>
  );
  return (
    <div className="rounded-xl border border-line bg-white p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold">Sale summary</h2>
        <span className={`rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${t.complete ? "bg-green-50 text-good" : t.costedLines ? "bg-amber-50 text-amber-800" : "bg-bg text-mute"}`}>
          {t.complete ? "Profit complete" : t.costedLines ? "Profit incomplete" : "Cost pending"}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {cell("Total sales", `₹${fmt(t.totalSales)}`)}
        {cell("Total cost (entered)", t.costedLines ? `₹${fmt(t.totalCost)}` : "–")}
        {cell("Total profit", t.costedLines ? `₹${fmt(t.profit)}` : "–", t.costedLines ? (t.profit < 0 ? "text-bad" : "text-good") : "")}
        {cell("Profit margin", t.marginPct !== null ? `${t.marginPct.toFixed(1)}%` : "–")}
      </div>
      {t.pendingLines > 0 && (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
          {t.pendingLines} line{t.pendingLines === 1 ? "" : "s"} (₹{fmt(t.pendingSales)}) without cost: <b>Cost pending</b>.{t.costedLines ? ` Profit and margin are for the ₹${fmt(t.costedSales)} with cost entered.` : " Profit shows once a cost or margin is entered."} You can add it later by editing the sale.
        </p>
      )}
    </div>
  );
}
