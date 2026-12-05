"use client";
import { useActionState, useState } from "react";
import { FormMessage, Submit, useKeepForm } from "./forms";
import { saveParty } from "@/lib/party-actions";
import { Field, Section, SaveBar, btnBig, inputCls } from "./ui";

export type PartyFormValues = {
  id: number;
  name: string;
  type: string;
  contactPerson: string;
  phone: string;
  whatsapp: string;
  email: string;
  address: string;
  town: string;
  category: string;
  notes: string;
  opening: number;
  active: boolean;
};

/** Add or edit a party. Roles are only labels: any party can be used on sales and purchases. */
export function PartyForm({ p, defaultType, categories = [], isOwner = true }: { p?: PartyFormValues; defaultType?: string; categories?: string[]; isOwner?: boolean }) {
  const [state, action] = useActionState(saveParty, undefined);
  const onSubmit = useKeepForm(action);
  const askDuplicate = !!state?.error && /different party/.test(state.error);
  // A new party's opening balance type follows its role (supplier: Payable) until it is chosen by hand
  const [role, setRole] = useState(p?.type ?? defaultType ?? "CUSTOMER");
  const [side, setSide] = useState(p ? (p.opening < 0 ? "WE_OWE" : "THEY_OWE") : ((defaultType ?? "CUSTOMER") === "SUPPLIER" ? "WE_OWE" : "THEY_OWE"));
  const [sideTouched, setSideTouched] = useState(!!p);
  return (
    <form onSubmit={onSubmit} className="max-w-3xl space-y-4">
      {p && <input type="hidden" name="id" value={p.id} />}
      <FormMessage state={state} />
      {askDuplicate && (
        <label className="flex items-center gap-2 rounded-[10px] border border-line bg-white px-3.5 py-2.5 text-sm">
          <input type="checkbox" name="confirmDuplicate" className="h-5 w-5" /> It&apos;s a different party, save it anyway
        </label>
      )}
      <Section title="Party">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Party name" className="sm:col-span-2">
            <input name="name" defaultValue={p?.name} required maxLength={120} className={inputCls} placeholder="e.g. Khozema Kirana Dewas" />
          </Field>
          <Field label="Role">
            <select
              name="type"
              value={role}
              onChange={(e) => {
                setRole(e.target.value);
                if (!sideTouched) setSide(e.target.value === "SUPPLIER" ? "WE_OWE" : "THEY_OWE");
              }}
              className={inputCls}
            >
              <option value="CUSTOMER">Customer</option>
              <option value="SUPPLIER">Supplier</option>
              <option value="BOTH">Both (customer &amp; supplier)</option>
            </select>
          </Field>
          <Field label="Category (optional)">
            <input name="category" defaultValue={p?.category} list="party-categories" maxLength={60} className={inputCls} placeholder="e.g. Kirana, Wholesaler" />
            <datalist id="party-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
          </Field>
          <p className="text-[12.5px] text-mute sm:col-span-2">The role is only a label. Any party can be chosen on a sale or a purchase.</p>
        </div>
      </Section>
      <Section title="Contact">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Mobile number"><input name="phone" defaultValue={p?.phone} inputMode="tel" maxLength={20} className={inputCls} /></Field>
          <Field label="WhatsApp number (optional)"><input name="whatsapp" defaultValue={p?.whatsapp} inputMode="tel" maxLength={20} className={inputCls} placeholder="If different from mobile" /></Field>
          <Field label="Contact person (optional)"><input name="contactPerson" defaultValue={p?.contactPerson} maxLength={120} className={inputCls} /></Field>
          <Field label="Email (optional)"><input name="email" type="email" defaultValue={p?.email} maxLength={120} className={inputCls} /></Field>
          <Field label="Address (optional)" className="sm:col-span-2"><input name="address" defaultValue={p?.address} maxLength={300} className={inputCls} /></Field>
          <Field label="Town (optional)"><input name="town" defaultValue={p?.town} maxLength={60} className={inputCls} /></Field>
        </div>
      </Section>
      <Section title="Opening balance">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Amount (₹)">
            <input name="openingBalance" inputMode="decimal" defaultValue={p ? Math.abs(p.opening) : 0} disabled={!!p && !isOwner} className={inputCls} />
          </Field>
          <Field label="Type">
            <select
              name="openingSide"
              value={side}
              onChange={(e) => {
                setSide(e.target.value);
                setSideTouched(true);
              }}
              disabled={!!p && !isOwner}
              className={inputCls}
            >
              <option value="THEY_OWE">Receivable (In) · Dr</option>
              <option value="WE_OWE">Payable (Out) · Cr</option>
            </select>
          </Field>
          {role === "SUPPLIER" && side === "THEY_OWE" && (!p || isOwner) && (
            <p className="text-[12.5px] font-medium text-[#9a5b00] sm:col-span-2">
              Check: a supplier with a Receivable (In) opening balance means money will come in from the supplier (for example an advance paid to them). If the shop has to pay this supplier, choose Payable (Out).
            </p>
          )}
          {p && !isOwner && (
            <>
              <input type="hidden" name="openingBalance" value={Math.abs(p.opening)} />
              <input type="hidden" name="openingSide" value={p.opening < 0 ? "WE_OWE" : "THEY_OWE"} />
              <p className="text-[12.5px] text-mute sm:col-span-2">Only the owner can change an opening balance.</p>
            </>
          )}
        </div>
      </Section>
      <Section title="More">
        <div className="grid gap-3">
          <Field label="Notes (optional)"><textarea name="notes" defaultValue={p?.notes} maxLength={1000} rows={2} className={inputCls} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={p?.active ?? true} className="h-5 w-5" /> Active (inactive parties are hidden from the pickers)</label>
        </div>
      </Section>
      <SaveBar>
        <Submit className={btnBig}>{p ? "Save party" : "Add party"}</Submit>
      </SaveBar>
    </form>
  );
}
