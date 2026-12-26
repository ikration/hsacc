"use client";
import { ActionForm, Submit } from "./forms";
import { saveSettings, saveAccount, saveCategory, saveUser } from "@/lib/actions";
import { Field, inputCls, btnGhost } from "./ui";

export function ShopForm({ s }: { s: Record<string, string> }) {
  return (
    <ActionForm action={saveSettings} className="grid gap-3 sm:grid-cols-2">
      {/* the shop name is edited under Shop Profile */}
      <input type="hidden" name="shopName" value={s.shopName} />
      <Field label="Currency"><select name="currency" defaultValue={s.currency} className={inputCls}><option value="INR">INR (₹)</option><option value="AED">AED</option></select></Field>
      <Field label="Default way to enter sales at closing">
        <select name="defaultInputMode" defaultValue={s.defaultInputMode} className={inputCls}>
          <option value="SALES">Sales amount ₹</option><option value="PROFIT">Profit ₹</option><option value="MARGIN_PCT">Gross margin % (profit ÷ sales)</option><option value="MARKUP_PCT">Markup % (profit ÷ cost)</option>
        </select>
      </Field>
      <Field label="Staff can edit entries from the last … days"><input name="staffEditDays" inputMode="numeric" defaultValue={s.staffEditDays} className={inputCls} /></Field>
      <Field label="Credit party pays fast: within … days"><input name="payFastDays" inputMode="numeric" defaultValue={s.payFastDays} className={inputCls} /></Field>
      <Field label="Credit party pays on time: within … days"><input name="payOnTimeDays" inputMode="numeric" defaultValue={s.payOnTimeDays} className={inputCls} /></Field>
      <div className="sm:col-span-2"><Submit>Save settings</Submit></div>
    </ActionForm>
  );
}

export function AccountForm({ a }: { a?: { id: number; name: string; type: string; opening: string; active: boolean } }) {
  return (
    <ActionForm action={saveAccount} resetOnOk={!a} className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto_auto]">
      {a && <input type="hidden" name="id" value={a.id} />}
      <Field label="Account"><input name="name" defaultValue={a?.name} required className={inputCls} placeholder="e.g. SBI current" /></Field>
      <Field label="Type"><select name="type" defaultValue={a?.type ?? "BANK"} className={inputCls}><option value="CASH">Cash</option><option value="BANK">Bank</option><option value="UPI">UPI</option></select></Field>
      <Field label="Opening ₹"><input name="openingBalance" inputMode="decimal" defaultValue={a?.opening ?? "0"} className={inputCls} /></Field>
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={a?.active ?? true} className="h-5 w-5" />Active</label>
      <Submit className={btnGhost}>{a ? "Save" : "Add"}</Submit>
    </ActionForm>
  );
}

export function CategoryForm() {
  return (
    <ActionForm action={saveCategory} resetOnOk className="flex items-end gap-2">
      <Field label="New expense category" className="flex-1"><input name="name" required className={inputCls} /></Field>
      <Submit className={btnGhost}>Add</Submit>
    </ActionForm>
  );
}

export function UserForm({ u }: { u?: { id: number; name: string; username: string; role: string; active: boolean } }) {
  return (
    <ActionForm action={saveUser} resetOnOk={!u} className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto_auto]">
      {u && <input type="hidden" name="id" value={u.id} />}
      <Field label="Name"><input name="name" defaultValue={u?.name} required className={inputCls} /></Field>
      <Field label="Username"><input name="username" defaultValue={u?.username} required autoCapitalize="none" className={inputCls} /></Field>
      <Field label={u ? "New password (optional)" : "Password"}><input name="password" type="password" autoComplete="new-password" className={inputCls} /></Field>
      <Field label="Role"><select name="role" defaultValue={u?.role ?? "STAFF"} className={inputCls}><option value="OWNER">Admin – full access</option><option value="STAFF">Editor – entries &amp; editing</option><option value="VIEWER">Viewer – read only</option></select></Field>
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={u?.active ?? true} className="h-5 w-5" />Active</label>
      <Submit className={btnGhost}>{u ? "Save" : "Add user"}</Submit>
    </ActionForm>
  );
}
