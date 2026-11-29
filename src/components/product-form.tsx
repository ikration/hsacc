"use client";
import { ActionForm, Submit } from "./forms";
import { saveProduct } from "@/lib/actions";
import { Field, inputCls } from "./ui";
import { SearchSelectField } from "./search-select";

export type ProductFormValue = { id: number; name: string; code: string; groupId: number | null; unit: string; lowStockQty: string; purchasePrice?: string; salePrice?: string; active: boolean };

export function ProductForm({ p, groups, defaultGroupId }: { p?: ProductFormValue; groups: { id: number; name: string }[]; defaultGroupId?: number }) {
  return (
    <ActionForm action={saveProduct} className="grid max-w-2xl gap-3 sm:grid-cols-2">
      {p && <input type="hidden" name="id" value={p.id} />}
      <Field label="Group (required)">
        <SearchSelectField name="groupId" defaultValue={p?.groupId ?? defaultGroupId ?? null} options={groups} required placeholder="Search group…" ariaLabel="Group" add={{ kind: "group", label: "group" }} />
      </Field>
      <Field label="Item name"><input name="name" defaultValue={p?.name} required className={inputCls} placeholder="e.g. Khaad med" /></Field>
      <Field label="Item code (optional)"><input name="code" defaultValue={p?.code} className={inputCls} placeholder="e.g. KH-01" /></Field>
      <Field label="Unit">
        <select name="unit" defaultValue={p?.unit ?? "pcs"} className={inputCls}>
          {["pcs", "dzn", "set", "kg", "mtr", "bundle"].map((u) => <option key={u}>{u}</option>)}
        </select>
      </Field>
      <Field label="Purchase price ₹ (optional)"><input name="purchasePrice" inputMode="decimal" defaultValue={p?.purchasePrice} className={`${inputCls} text-right`} placeholder="If known" /></Field>
      <Field label="Selling price ₹ (optional)"><input name="salePrice" inputMode="decimal" defaultValue={p?.salePrice} className={`${inputCls} text-right`} placeholder="If fixed" /></Field>
      <Field label="Low stock alert at (qty)"><input name="lowStockQty" inputMode="decimal" defaultValue={p?.lowStockQty ?? "0"} className={inputCls} /></Field>
      <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" name="active" defaultChecked={p?.active ?? true} className="h-5 w-5" /> Active (shown in forms). Inactive items keep their history.</label>
      {p && <p className="text-[13px] text-mute sm:col-span-2">Changing the group affects new entries only. Past purchases and sales stay under the group they were saved with.</p>}
      <div className="sm:col-span-2"><Submit>{p ? "Save item" : "Add item"}</Submit></div>
    </ActionForm>
  );
}
