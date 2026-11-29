"use client";
import { useActionState, useState } from "react";
import { saveSale } from "@/lib/actions";
import { FormMessage, Submit, useKeepForm } from "./forms";
import { Field, inputCls, btnGhost } from "./ui";
import { ProductPicker, findProduct, type ProductOpt, type GroupOpt } from "./product-picker";
import { SearchSelect } from "./search-select";

type Opt = { id: number; name: string };
type Acc = { id: number; name: string; type: string };
type Line = { key: number; productId: number | ""; qty: string; rate: string; amount: string };

const n = (s: string) => (s.trim() === "" || isNaN(Number(s)) ? 0 : Number(s));
const r2 = (x: number) => Math.round(x * 100) / 100;
const fmt = (x: number) => x.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export type SaleInitial = {
  id?: number;
  channel: "RETAIL" | "WHOLESALE";
  date: string;
  partyId: number | null;
  note: string;
  discount: string;
  lines: { productId: number; qty: string; rate: string; amount: string }[];
  payments: { accountId: number; amount: string }[];
};

export function SaleForm({ products, groups, customers, accounts, initial }: { products: ProductOpt[]; groups: GroupOpt[]; customers: Opt[]; accounts: Acc[]; initial: SaleInitial }) {
  const [state, action, busy] = useActionState(saveSale, undefined);
  const onSubmit = useKeepForm(action);
  const [clientKey] = useState(() => crypto.randomUUID());
  const wholesale = initial.channel === "WHOLESALE";
  const [date, setDate] = useState(initial.date);
  const [partyId, setPartyId] = useState<number | "">(initial.partyId ?? "");
  const [note, setNote] = useState(initial.note);
  const [discount, setDiscount] = useState(initial.discount);
  const [lines, setLines] = useState<Line[]>(
    initial.lines.length ? initial.lines.map((l, i) => ({ key: i, ...l })) : [{ key: 0, productId: "", qty: "", rate: "", amount: "" }],
  );
  const [typed, setTyped] = useState<Record<number, string>>(() => Object.fromEntries(initial.payments.map((p) => [p.accountId, p.amount])));
  // "cash"/"bank": the whole total is received there and follows the total as items change
  const [mode, setMode] = useState<"cash" | "bank" | "credit" | "split">(initial.id ? "split" : wholesale ? "split" : "cash");
  const prod = (pid: number | "") => findProduct(products, pid);

  const set = (key: number, patch: Partial<Line>) =>
    setLines((ls) =>
      ls.map((l) => {
        if (l.key !== key) return l;
        const nl = { ...l, ...patch };
        if ("productId" in patch) {
          const p = prod(nl.productId);
          if (p?.rate && !nl.rate) nl.rate = String(p.rate);
        }
        // amount follows qty x price unless the amount itself was typed
        if (("qty" in patch || "rate" in patch || "productId" in patch) && n(nl.rate) > 0) nl.amount = String(r2(n(nl.qty) * n(nl.rate)));
        if ("amount" in patch && n(nl.qty) > 0) nl.rate = String(r2(n(nl.amount) / n(nl.qty)));
        return nl;
      }),
    );

  const gross = r2(lines.reduce((a, l) => a + n(l.amount), 0));
  const total = r2(gross - n(discount));
  const cost = r2(lines.reduce((a, l) => a + n(l.qty) * (prod(l.productId)?.cost ?? 0), 0));
  const cash = accounts.find((a) => a.type === "CASH");
  const bank = accounts.find((a) => a.type !== "CASH");
  const pay: Record<number, string> =
    mode === "cash" && cash ? { [cash.id]: String(total) } : mode === "bank" && bank ? { [bank.id]: String(total) } : mode === "credit" ? {} : typed;
  const setPay = (f: (p: Record<number, string>) => Record<number, string>) => {
    setTyped(f(pay));
    setMode("split");
  };
  const paid = r2(Object.values(pay).reduce((a, v) => a + n(v), 0));
  const credit = r2(total - paid);
  const modeBtn = (m: typeof mode, label: string) => (
    <button type="button" onClick={() => (m === "split" && setTyped(pay), setMode(m))} className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${mode === m ? "border-navy bg-navy text-white" : "border-line bg-white"}`}>
      {label}
    </button>
  );

  const payload = JSON.stringify({
    id: initial.id,
    clientKey: initial.id ? undefined : clientKey,
    channel: initial.channel,
    date,
    partyId: partyId === "" ? null : partyId,
    note,
    discount: discount || "0",
    lines: lines
      .filter((l) => l.productId !== "" || n(l.qty) || n(l.amount))
      .map((l) => ({ productId: l.productId, groupId: prod(l.productId)?.groupId ?? null, qty: l.qty, rate: l.rate === "" ? null : l.rate, amount: l.amount || "0" })),
    payments: Object.entries(pay).filter(([, v]) => n(v) > 0).map(([accountId, amount]) => ({ accountId: Number(accountId), amount })),
  });

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="data" value={payload} />
      <FormMessage state={state} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Date">
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} required />
        </Field>
        <Field label={wholesale ? "Customer (required)" : "Customer (only for credit)"} className="sm:col-span-2">
          <SearchSelect
            options={customers}
            value={partyId}
            onChange={setPartyId}
            emptyLabel={wholesale ? undefined : "Walk-in customer"}
            placeholder={wholesale ? "Search customer…" : "Walk-in customer (type to search)"}
            required={wholesale}
            ariaLabel="Customer"
            add={{ kind: "customer", label: "customer" }}
          />
        </Field>
      </div>

      <div className="rounded-xl border border-line bg-white p-3">
        <div className="mb-2 flex items-baseline justify-between">
          <div className="font-semibold">Items sold</div>
          {!wholesale && <div className="text-[13px] text-mute">One sale, or the whole day&apos;s retail item by item.</div>}
        </div>
        <div className="space-y-2">
          {lines.map((l) => {
            const p = prod(l.productId);
            const lineProfit = p && n(l.qty) ? n(l.amount) - n(l.qty) * (p.cost ?? 0) : null;
            return (
              <div key={l.key} className="grid grid-cols-3 gap-2 border-b border-line pb-2 last:border-0 sm:grid-cols-[minmax(0,3fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)_auto] sm:items-end">
                <Field label="Group and item" className="col-span-3 sm:col-span-1">
                  <ProductPicker products={products} groups={groups} value={l.productId} onChange={(id) => set(l.key, { productId: id })} />
                </Field>
                <Field label={`Qty${p ? ` (${p.unit})` : ""}`}>
                  <input inputMode="decimal" value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} className={`${inputCls} text-right`} />
                </Field>
                <Field label="Price">
                  <input inputMode="decimal" value={l.rate} onChange={(e) => set(l.key, { rate: e.target.value })} className={`${inputCls} text-right`} />
                </Field>
                <Field label="Amount ₹">
                  <input inputMode="decimal" value={l.amount} onChange={(e) => set(l.key, { amount: e.target.value })} className={`${inputCls} text-right font-semibold`} />
                </Field>
                <div className="col-span-3 flex items-center justify-between gap-2 text-[12px] text-mute sm:col-span-1 sm:block sm:pb-1 sm:text-right">
                  {p && (
                    <span className={p.stock !== undefined && n(l.qty) > p.stock ? "text-bad" : ""}>
                      In stock {p.stock ?? 0}
                      {lineProfit !== null && p.cost ? <> · profit ₹{fmt(lineProfit)}</> : null}
                    </span>
                  )}
                  {lines.length > 1 && (
                    <button type="button" className="ml-2 text-bad" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>
                      Remove
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <button type="button" className={`${btnGhost} mt-2`} onClick={() => setLines((ls) => [...ls, { key: Math.max(...ls.map((x) => x.key)) + 1, productId: "", qty: "", rate: "", amount: "" }])}>
          + Add item
        </button>
      </div>

      <div className="rounded-xl border border-line bg-white p-3">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <span className="font-semibold">Payment</span>
          {cash && modeBtn("cash", "Cash")}
          {bank && modeBtn("bank", "Bank / UPI")}
          {modeBtn("credit", "Credit")}
          {modeBtn("split", "Split")}
          <span className="text-[13px] text-mute">Split: type each amount below; the rest is credit.</span>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {accounts.map((a) => (
            <Field key={a.id} label={a.name}>
              <input inputMode="decimal" value={pay[a.id] ?? ""} onChange={(e) => setPay((p) => ({ ...p, [a.id]: e.target.value }))} className={`${inputCls} text-right`} />
            </Field>
          ))}
          <Field label="Credit (on customer)">
            <div className={`num flex min-h-11 items-center justify-end rounded-lg bg-tint px-3 font-semibold ${credit < 0 || (credit > 0 && partyId === "") ? "text-bad" : ""}`}>{fmt(credit)}</div>
          </Field>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Discount ₹ (optional)">
          <input inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} className={`${inputCls} text-right`} />
        </Field>
        <Field label="Remarks (optional)" className="sm:col-span-2">
          <input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
        </Field>
      </div>

      <div className="sticky bottom-24 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-tint p-3 md:bottom-2">
        <div className="text-sm">
          <div>
            Total <span className="num text-lg font-bold">₹{fmt(total)}</span>
            {cost > 0 && <span className="ml-2 text-mute">profit ≈ ₹{fmt(r2(total - cost))}</span>}
          </div>
          <div className={credit < 0 || (credit > 0 && partyId === "") ? "text-bad" : "text-mute"}>
            {credit < 0 ? "Received is more than the total" : credit > 0 ? (partyId === "" ? `₹${fmt(credit)} unpaid: choose the customer or enter the payment` : `₹${fmt(credit)} goes on the customer's account`) : "Fully paid"}
          </div>
        </div>
        <Submit busy={busy}>{initial.id ? "Save changes" : wholesale ? "Save invoice" : "Save sale"}</Submit>
      </div>
    </form>
  );
}
