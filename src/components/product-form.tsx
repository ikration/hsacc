"use client";
import { ActionForm, Submit } from "./forms";
import { saveProduct } from "@/lib/actions";
import { Field, inputCls } from "./ui";

export function ProductForm({ p, groups }: { p?: { id: number; name: string; group: string; unit: string; lowStockQty: string; active: boolean }; groups: string[] }) {
  return (
    <ActionForm action={saveProduct} className="grid max-w-2xl gap-3 sm:grid-cols-2">
      {p && <input type="hidden" name="id" value={p.id} />}
      <Field label="Product name"><input name="name" defaultValue={p?.name} required className={inputCls} placeholder="e.g. Khaad med" /></Field>
      <Field label="Group">
        <input name="groupName" defaultValue={p?.group} list="groups" className={inputCls} placeholder="e.g. Khaad, Net, Bags" />
        <datalist id="groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
      </Field>
      <Field label="Unit">
        <select name="unit" defaultValue={p?.unit ?? "pcs"} className={inputCls}>
          {["pcs", "dzn", "set", "kg", "mtr", "bundle"].map((u) => <option key={u}>{u}</option>)}
        </select>
      </Field>
      <Field label="Low stock alert at (qty)"><input name="lowStockQty" inputMode="decimal" defaultValue={p?.lowStockQty ?? "0"} className={inputCls} /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={p?.active ?? true} className="h-5 w-5" /> Active (shown in forms)</label>
      <div className="sm:col-span-2"><Submit>{p ? "Save product" : "Add product"}</Submit></div>
    </ActionForm>
  );
}
