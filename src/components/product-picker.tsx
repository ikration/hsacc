"use client";
import { inputCls } from "./ui";

export type ProductOpt = { id: number; name: string; unit: string; group: string | null };

/** Native select grouped by product group: fast on phones, searchable by typing on desktop. */
export function ProductPicker({ products, value, onChange }: { products: ProductOpt[]; value: number | ""; onChange: (id: number | "") => void }) {
  const groups = new Map<string, ProductOpt[]>();
  for (const p of products) {
    const g = p.group ?? "Other";
    groups.set(g, [...(groups.get(g) ?? []), p]);
  }
  return (
    <select value={value} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : "")} className={inputCls}>
      <option value="">Choose product…</option>
      {[...groups.entries()].map(([g, ps]) => (
        <optgroup key={g} label={g}>
          {ps.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
