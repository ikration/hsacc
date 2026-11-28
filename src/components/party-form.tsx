"use client";
import { ActionForm, Submit } from "./forms";
import { saveParty } from "@/lib/actions";
import { Field, inputCls } from "./ui";

export function PartyForm({ p, defaultType }: { p?: { id: number; name: string; type: string; phone: string; town: string; opening: number; active: boolean }; defaultType?: string }) {
  return (
    <ActionForm action={saveParty} className="grid max-w-2xl gap-3 sm:grid-cols-2">
      {p && <input type="hidden" name="id" value={p.id} />}
      <Field label="Name"><input name="name" defaultValue={p?.name} required className={inputCls} placeholder="e.g. Khozema Kirana Dewas" /></Field>
      <Field label="Type">
        <select name="type" defaultValue={p?.type ?? defaultType ?? "CUSTOMER"} className={inputCls}>
          <option value="CUSTOMER">Customer</option><option value="SUPPLIER">Supplier</option><option value="BOTH">Both</option>
        </select>
      </Field>
      <Field label="Phone"><input name="phone" defaultValue={p?.phone} inputMode="tel" className={inputCls} /></Field>
      <Field label="Town"><input name="town" defaultValue={p?.town} className={inputCls} /></Field>
      <Field label="Opening balance (₹)"><input name="openingBalance" inputMode="decimal" defaultValue={p ? Math.abs(p.opening) : 0} className={inputCls} /></Field>
      <Field label="Opening balance is">
        <select name="openingSide" defaultValue={p && p.opening < 0 ? "WE_OWE" : "THEY_OWE"} className={inputCls}>
          <option value="THEY_OWE">They owe us (or advance we gave)</option><option value="WE_OWE">We owe them</option>
        </select>
      </Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={p?.active ?? true} className="h-5 w-5" /> Active</label>
      <div className="sm:col-span-2"><Submit>{p ? "Save" : "Add party"}</Submit></div>
    </ActionForm>
  );
}
