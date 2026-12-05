"use client";
import { chipBtn } from "./ui";

export type Channel = "RETAIL" | "WHOLESALE";

/**
 * Retail / Wholesale choice on the Edit sale screens, for a sale saved as the wrong type. Changing it
 * changes only the type (and the party rule): amounts, stock, the party's account and cash / bank stay.
 */
export function SaleTypeChoice({ value, onChange, saved }: { value: Channel; onChange: (c: Channel) => void; saved: Channel }) {
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Sale type">
      <span className="mr-1 text-sm font-medium text-mute">Sale type</span>
      {(["RETAIL", "WHOLESALE"] as const).map((c) => (
        <button key={c} type="button" role="radio" aria-checked={value === c} onClick={() => onChange(c)} className={chipBtn(value === c)}>
          {c === "WHOLESALE" ? "Wholesale" : "Retail"}
        </button>
      ))}
      {value !== saved && <span className="text-[13px] text-navy">Saved as {saved === "WHOLESALE" ? "wholesale" : "retail"}; it changes when you save.</span>}
    </div>
  );
}
