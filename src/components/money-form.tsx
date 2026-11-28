"use client";
import { useActionState, useState } from "react";
import { saveMoney } from "@/lib/actions";
import { FormMessage, Submit, useKeepForm } from "./forms";
import { Field, inputCls } from "./ui";

type Opt = { id: number; name: string };
type T = "RECEIPT" | "PAYMENT" | "EXPENSE" | "TRANSFER";

const fmt = (x: number) => "₹" + Math.abs(x).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** + they owe us, - we owe them */
function describe(b: number, isSupplierSide: boolean) {
  if (Math.abs(b) < 0.005) return "All clear";
  if (b > 0) return (isSupplierSide ? "Advance given " : "They owe ") + fmt(b);
  return "We owe " + fmt(b);
}

export type MoneyInitial = {
  id?: number;
  type: T;
  date: string;
  partyId: number | null;
  accountId: number | null;
  toAccountId: number | null;
  expenseCategoryId: number | null;
  amount: string;
  note: string;
};

export function MoneyForm({
  initial,
  customers,
  suppliers,
  accounts,
  categories,
  balances,
  allowTypeSwitch,
}: {
  initial: MoneyInitial;
  customers: Opt[];
  suppliers: Opt[];
  accounts: Opt[];
  categories: Opt[];
  balances: Record<number, number>;
  allowTypeSwitch: boolean;
}) {
  const [state, action, busy] = useActionState(saveMoney, undefined);
  const onSubmit = useKeepForm(action);
  const [clientKey] = useState(() => crypto.randomUUID());
  const [type, setType] = useState<T>(initial.type);
  const [date, setDate] = useState(initial.date);
  const [partyId, setPartyId] = useState<number | "">(initial.partyId ?? "");
  const [accountId, setAccountId] = useState<number | "">(initial.accountId ?? accounts[0]?.id ?? "");
  const [toAccountId, setToAccountId] = useState<number | "">(initial.toAccountId ?? accounts[1]?.id ?? "");
  const [cat, setCat] = useState<number | "">(initial.expenseCategoryId ?? "");
  const [amount, setAmount] = useState(initial.amount);
  const [note, setNote] = useState(initial.note);

  const parties = type === "RECEIPT" ? customers : suppliers;
  const amt = Number(amount) || 0;
  // When editing, the stored balance already includes this entry; take it out to show the "before" figure.
  const editAdj = initial.id && initial.partyId === partyId ? (initial.type === "RECEIPT" ? Number(initial.amount) : -Number(initial.amount)) : 0;
  const before = partyId !== "" ? (balances[partyId] ?? 0) + editAdj : 0;
  const after = type === "RECEIPT" ? before - amt : before + amt;

  const payload = JSON.stringify({
    id: initial.id ?? null,
    clientKey: initial.id ? undefined : clientKey,
    type,
    date,
    partyId: partyId || null,
    accountId: accountId || null,
    toAccountId: toAccountId || null,
    expenseCategoryId: cat || null,
    amount: amount || "0",
    note,
  });

  return (
    <form onSubmit={onSubmit} className="max-w-xl space-y-4">
      <input type="hidden" name="data" value={payload} />
      <FormMessage state={state} />
      {allowTypeSwitch && (
        <div className="grid grid-cols-2 rounded-xl border border-line bg-white p-1">
          {(["PAYMENT", "RECEIPT"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => {
                setType(t);
                setPartyId("");
              }}
              className={`min-h-10 rounded-lg text-sm font-semibold ${type === t ? (t === "RECEIPT" ? "bg-good text-white" : "bg-navy text-white") : "text-mute"}`}
            >
              {t === "PAYMENT" ? "Payment out (to supplier)" : "Receipt in (from customer)"}
            </button>
          ))}
        </div>
      )}

      {(type === "RECEIPT" || type === "PAYMENT") && (
        <>
          <Field label={type === "RECEIPT" ? "From customer" : "To supplier"}>
            <select value={partyId} onChange={(e) => setPartyId(e.target.value ? Number(e.target.value) : "")} className={inputCls} required>
              <option value="">Choose…</option>
              {parties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          {partyId !== "" && (
            <div className="flex justify-between rounded-xl border border-line bg-white px-3 py-2.5 text-sm">
              <span className="text-mute">Balance now</span>
              <span className="num font-semibold">{describe(before, type === "PAYMENT")}</span>
            </div>
          )}
        </>
      )}

      {type === "EXPENSE" && (
        <Field label="Category">
          <select value={cat} onChange={(e) => setCat(e.target.value ? Number(e.target.value) : "")} className={inputCls} required>
            <option value="">Choose…</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Field label="Amount (₹)">
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className={`${inputCls} text-right`} required />
        </Field>
        <Field label="Date">
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} required />
        </Field>
      </div>

      <div className={type === "TRANSFER" ? "grid grid-cols-2 gap-3" : ""}>
        <Field label={type === "RECEIPT" ? "Received into" : type === "TRANSFER" ? "From account" : "Paid from"}>
          <div className="flex flex-wrap gap-2">
            {accounts.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => setAccountId(a.id)}
                className={`min-h-10 rounded-full border px-4 text-sm font-semibold ${accountId === a.id ? "border-navy bg-tint text-navy" : "border-line bg-white"}`}
              >
                {a.name}
              </button>
            ))}
          </div>
        </Field>
        {type === "TRANSFER" && (
          <Field label="To account">
            <div className="flex flex-wrap gap-2">
              {accounts.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setToAccountId(a.id)}
                  className={`min-h-10 rounded-full border px-4 text-sm font-semibold ${toAccountId === a.id ? "border-navy bg-tint text-navy" : "border-line bg-white"}`}
                >
                  {a.name}
                </button>
              ))}
            </div>
          </Field>
        )}
      </div>

      <Field label="Note">
        <input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} placeholder={type === "PAYMENT" ? "e.g. Khaad payment, Advance" : ""} />
      </Field>

      {(type === "RECEIPT" || type === "PAYMENT") && partyId !== "" && (
        <div className="flex justify-between rounded-xl bg-tint px-3 py-2.5 text-sm">
          <span>Balance after saving</span>
          <span className={`num font-semibold ${Math.abs(after) < 0.005 ? "text-good" : ""}`}>{describe(after, type === "PAYMENT")}</span>
        </div>
      )}
      <Submit busy={busy}>Save</Submit>
    </form>
  );
}
