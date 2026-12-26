"use client";
import { useActionState, useState } from "react";
import { saveMoney } from "@/lib/actions";
import { FormMessage, Submit, useKeepForm } from "./forms";
import { Field, inputCls, chipBtn, SaveBar, btnBig } from "./ui";
import { Icon } from "./icons";
import { SearchSelect } from "./search-select";
import { InvoicePicker } from "./invoice-picker";
import { pickedTotal, picksToList, type PickInvoice, type Picks } from "@/lib/settle-pick";

type Opt = { id: number; name: string };
type T = "RECEIPT" | "PAYMENT" | "EXPENSE" | "TRANSFER";

const fmt = (x: number) => "₹" + Math.abs(x).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Net balance in words: + they owe us, - we owe them */
function describe(b: number) {
  if (Math.abs(b) < 0.005) return "Settled";
  if (b > 0) return "Net receivable " + fmt(b);
  return "Net payable " + fmt(b);
}
export type PartyBal = { receive: number; pay: number; net: number };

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
  /** receipts: invoices already chosen (editing, or "Receive" on an invoice) */
  picks?: Picks;
};

export function MoneyForm({
  initial,
  customers,
  suppliers,
  accounts,
  categories,
  balances,
  invoices = {},
  allowTypeSwitch,
}: {
  initial: MoneyInitial;
  customers: Opt[];
  suppliers: Opt[];
  accounts: Opt[];
  categories: Opt[];
  balances: Record<number, PartyBal>;
  /** unpaid invoices of each party, oldest first */
  invoices?: Record<number, PickInvoice[]>;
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
  const [picks, setPicks] = useState<Picks>(initial.picks ?? {});
  // until an amount is typed, it follows the invoices ticked
  const [amountTyped, setAmountTyped] = useState(!!initial.id);
  const open = type === "RECEIPT" && partyId !== "" ? invoices[partyId] ?? [] : [];
  const choose = (p: Picks) => {
    setPicks(p);
    if (!amountTyped) setAmount(pickedTotal(p) ? String(pickedTotal(p)) : "");
  };
  const chooseParty = (id: number | "") => {
    setPartyId(id);
    if (id !== partyId) choose({});
  };

  // Every party can be chosen on a receipt or a payment; the usual ones for this type come first.
  const parties = type === "RECEIPT" ? customers : suppliers;
  const amt = Number(amount) || 0;
  // When editing, the stored balance already includes this entry; take it out to show the "before" figure.
  const editing = !!initial.id && initial.partyId === partyId;
  const editAdj = editing ? (initial.type === "RECEIPT" ? Number(initial.amount) : -Number(initial.amount)) : 0;
  const pb = partyId !== "" ? balances[partyId] : undefined;
  const before = (pb?.net ?? 0) + editAdj;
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
    ...(type === "RECEIPT" ? { settle: picksToList(picks) } : {}),
  });

  const inflow = type === "RECEIPT";
  const accent = type === "RECEIPT" ? "text-good" : type === "TRANSFER" ? "text-navy" : "text-bad";
  const saveLabel = { RECEIPT: "Save receipt", PAYMENT: "Save payment", EXPENSE: "Save expense", TRANSFER: "Save transfer" }[type];
  const accountChips = (val: number | "", set: (id: number) => void) => (
    <div className="flex flex-wrap gap-2">
      {accounts.map((a) => (
        <button key={a.id} type="button" onClick={() => set(a.id)} className={chipBtn(val === a.id)}>
          {a.name}
        </button>
      ))}
    </div>
  );

  return (
    <form onSubmit={onSubmit} className="max-w-xl space-y-4">
      <input type="hidden" name="data" value={payload} />
      <FormMessage state={state} />
      {allowTypeSwitch && (
        <div className="grid grid-cols-2 rounded-xl bg-[#eef0f3] p-1">
          {(["PAYMENT", "RECEIPT"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => {
                setType(t);
                chooseParty("");
              }}
              className={`flex min-h-11 items-center justify-center gap-1.5 rounded-lg text-sm font-semibold transition-colors ${type === t ? `bg-white shadow-[0_1px_2px_rgba(16,24,40,.12)] ${t === "RECEIPT" ? "text-good" : "text-bad"}` : "text-mute"}`}
            >
              <Icon name={t === "RECEIPT" ? "arrowIn" : "arrowOut"} className="size-4" strokeWidth={2.2} />
              {t === "PAYMENT" ? "Payment (money out)" : "Receipt (money in)"}
            </button>
          ))}
        </div>
      )}

      <section className="rounded-xl border border-line bg-white p-4 md:p-5">
        <label className="block text-center">
          <span className="text-[13px] font-medium text-mute">{inflow ? "Amount received" : type === "TRANSFER" ? "Amount moved" : "Amount paid"}</span>
          <span className={`mt-1 flex items-center justify-center gap-1 ${accent}`}>
            <span className="text-3xl font-semibold">₹</span>
            <input
              inputMode="decimal"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                setAmountTyped(e.target.value !== "");
              }}
              placeholder="0"
              required
              autoFocus={!initial.id}
              aria-label="Amount"
              style={{ width: `${Math.min(12, Math.max(1, amount.length)) + 0.6}ch` }}
              className="num min-w-0 bg-transparent text-left text-4xl font-semibold tracking-tight outline-none placeholder:text-[#d0d5dd]"
            />
          </span>
        </label>
      </section>

      <section className="space-y-4 rounded-xl border border-line bg-white p-4 md:p-5">
        {(type === "RECEIPT" || type === "PAYMENT") && (
          <Field label={type === "RECEIPT" ? "Received from" : "Paid to"}>
            <SearchSelect
              key={type}
              options={parties}
              value={partyId}
              onChange={chooseParty}
              required
              placeholder="Search party (name or mobile)…"
              ariaLabel="Party"
              add={type === "RECEIPT" ? { kind: "customer", label: "party" } : { kind: "supplier", label: "party" }}
            />
            {partyId !== "" && (
              <span className="mt-2 block rounded-[10px] bg-bg px-3 py-2 text-[13px]">
                {pb && !editing && (
                  <span className="flex flex-wrap justify-between gap-x-3">
                    <span>Receivable (In) <b className="num text-good">{fmt(pb.receive)}</b></span>
                    <span>Payable (Out) <b className="num text-bad">{fmt(pb.pay)}</b></span>
                  </span>
                )}
                <span className="mt-0.5 flex flex-wrap justify-between gap-x-3">
                  <span className="text-mute">{editing ? "Before this entry" : "Now"}: {describe(before)}</span>
                  {amt > 0 && <span className={`font-medium ${Math.abs(after) < 0.005 ? "text-good" : "text-ink"}`}>After: {describe(after)}</span>}
                </span>
              </span>
            )}
          </Field>
        )}

        {open.length > 0 && <InvoicePicker invoices={open} picks={picks} setPicks={choose} amount={amt} amountTyped={amountTyped} />}

        {type === "EXPENSE" && (
          <Field label="Category">
            <SearchSelect options={categories} value={cat} onChange={setCat} required placeholder="Search category…" ariaLabel="Category" add={{ kind: "category", label: "category" }} />
          </Field>
        )}

        {type === "TRANSFER" ? (
          <>
            <Field label="From">{accountChips(accountId, setAccountId)}</Field>
            <Field label="To">{accountChips(toAccountId, setToAccountId)}</Field>
          </>
        ) : (
          <Field label={inflow ? "Received in" : "Paid from"}>{accountChips(accountId, setAccountId)}</Field>
        )}

        <div className="grid grid-cols-2 gap-3">
          <Field label="Date">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} required />
          </Field>
          <Field label={type === "EXPENSE" ? "Note (optional)" : "Purpose / ref. (optional)"}>
            <input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} placeholder={type === "PAYMENT" ? "e.g. Advance, UPI ref" : type === "RECEIPT" ? "e.g. UPI ref" : ""} />
          </Field>
        </div>
      </section>

      <SaveBar summary={amt > 0 ? <span className={`num text-lg font-semibold ${accent}`}>{fmt(amt)}</span> : undefined}>
        <Submit busy={busy} className={btnBig}>{saveLabel}</Submit>
      </SaveBar>
    </form>
  );
}
