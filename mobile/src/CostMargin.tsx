import { useState } from "react";
import { costBoxes, hasQty, lineCost, lineFigures, switchPer, type CostBasis, type CostInput, type SaleTotals } from "./margin";
import { cleanNum, money, moneyShort } from "./format";
import { Icon } from "./icons";

const OPEN_KEY = "hs_cost_open";
const readOpen = () => {
  try {
    return localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
};

/** Whether "Cost & Margin" is open; remembered, so it opens the same way for the next item. */
export function useCostOpen() {
  const [open, setOpen] = useState(readOpen);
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

/** "Profit ₹120 · 12%" or "Cost pending", for item rows. */
export function CostTag({ sales, cost }: { sales: number; cost: number | null }) {
  const f = lineFigures(sales, cost);
  if (f.pending) return <span className="cost-tag pending">Cost pending</span>;
  return <span className={"cost-tag " + (f.profit! < 0 ? "neg" : "pos")}>Profit {moneyShort(f.profit!)}{f.marginPct != null ? ` · ${f.marginPct}%` : ""}</span>;
}

/**
 * Optional Cost & Margin on a sale item: cost price, profit and margin % boxes that fill each other
 * in. Folded by default (one tap to open), never required: an item without it is saved as Cost pending.
 */
export function CostMargin({ sales, qty, unit, value, onChange }: { sales: number; qty: number | null; unit: string; value: CostInput; onChange: (c: CostInput) => void }) {
  const [open, setOpen] = useCostOpen();
  const cost = lineCost(sales, qty, value);
  const f = lineFigures(sales, cost);
  const boxes = costBoxes(sales, qty, value);
  const perUnit = value.per === "unit" && hasQty(qty);
  const u = unit || "unit";
  const box = (basis: CostBasis, label: string) => (
    <label className="field cm-box">
      <span>{label}</span>
      <input
        className={"input num" + (value.basis === basis && value.value ? " typed" : "")}
        type="text"
        inputMode="decimal"
        enterKeyHint="done"
        autoComplete="off"
        aria-label={label}
        placeholder="–"
        value={boxes[basis]}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => onChange({ ...value, basis, value: cleanNum(e.target.value) })}
      />
    </label>
  );
  return (
    <div className={"cost-margin" + (open ? " open" : "")}>
      <button type="button" className="cm-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="chevron" size={18} />
        <span className="cm-title">
          Cost &amp; Margin <small>(optional)</small>
        </span>
        {sales > 0 && <CostTag sales={sales} cost={cost} />}
      </button>
      {open && (
        <div className="cm-body">
          {hasQty(qty) && (
            <div className="seg small" role="radiogroup" aria-label="Cost and profit typed">
              <button type="button" role="radio" aria-checked={perUnit} className={perUnit ? "on" : ""} onClick={() => onChange(switchPer(sales, qty, value, "unit"))}>
                Per {u}
              </button>
              <button type="button" role="radio" aria-checked={!perUnit} className={!perUnit ? "on" : ""} onClick={() => onChange(switchPer(sales, qty, value, "line"))}>
                Line total
              </button>
            </div>
          )}
          <div className="cm-grid">
            {box("cost", perUnit ? `Cost / ${u}` : "Cost")}
            {box("profit", perUnit ? `Profit / ${u}` : "Profit")}
            {box("pct", "Margin %")}
          </div>
          <div className={"cm-result " + (f.pending ? "pending" : f.profit! < 0 ? "neg" : "pos")}>
            {f.pending ? (
              <span>Type any one box. Left empty, this item is saved as Cost pending.</span>
            ) : (
              <>
                <span>Cost {money(f.cost!)}</span>
                <b>
                  {f.profit! < 0 ? "Loss" : "Profit"} {money(Math.abs(f.profit!))}
                  {f.marginPct != null ? ` · ${f.marginPct}%` : ""}
                </b>
              </>
            )}
          </div>
          {cost != null && cost < 0 && <div className="error-box">Cost can’t be below zero. Check the margin.</div>}
        </div>
      )}
    </div>
  );
}

/** Bottom-of-invoice profit summary; lines without a cost are kept apart as Cost pending. */
export function ProfitSummary({ t }: { t: SaleTotals }) {
  if (!t.totalSales) return null;
  return (
    <div className="profit-sum">
      <div className="ps-head">
        <b>Profit</b>
        <span className={"cost-tag " + (t.complete ? "pos" : "pending")}>{t.complete ? "Complete" : t.costedLines ? "Incomplete" : "Cost pending"}</span>
      </div>
      <div className="profit-strip four">
        <div>
          <small>Total sales</small>
          <b>{moneyShort(t.totalSales)}</b>
        </div>
        <div>
          <small>Cost entered</small>
          <b>{t.costedLines ? moneyShort(t.totalCost) : "–"}</b>
        </div>
        <div>
          <small>Profit</small>
          <b className={t.profit < 0 ? "neg" : ""}>{t.costedLines ? moneyShort(t.profit) : "–"}</b>
        </div>
        <div>
          <small>Margin</small>
          <b>{t.marginPct != null ? `${t.marginPct}%` : "–"}</b>
        </div>
      </div>
      {t.pendingLines > 0 && (
        <div className="hint" style={{ margin: "8px 0 0" }}>
          {t.pendingLines} item{t.pendingLines === 1 ? "" : "s"} ({money(t.pendingSales)}) without cost.{t.costedLines ? " Profit is for the items with cost only." : " Open Cost & Margin on an item to see profit."}
        </div>
      )}
    </div>
  );
}
