"use client";
import { useActionState, useMemo, useState } from "react";
import { savePurchase } from "@/lib/actions";
import { FormMessage, Submit, useKeepForm } from "./forms";
import { Field, inputCls, btnGhost } from "./ui";
import { ProductPicker, findProduct, type ProductOpt } from "./product-picker";
import { SearchSelect } from "./search-select";

type Opt = { id: number; name: string };
type Line = { key: number; productId: number | ""; qty: string; rate: string; amount: string };

const n = (s: string) => (s.trim() === "" || isNaN(Number(s)) ? 0 : Number(s));
const r2 = (x: number) => Math.round(x * 100) / 100;
const fmt = (x: number) => x.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export type PurchaseInitial = {
  id?: number;
  date: string;
  partyId: number | null;
  billNo: string;
  note: string;
  paidAmount: string;
  accountId: number | null;
  lines: { productId: number; qty: string; amount: string }[];
};

export function PurchaseForm({
  products,
  suppliers,
  accounts,
  initial,
}: {
  products: ProductOpt[];
  suppliers: Opt[];
  accounts: Opt[];
  initial: PurchaseInitial;
}) {
  const [state, action, busy] = useActionState(savePurchase, undefined);
  const onSubmit = useKeepForm(action);
  const [clientKey] = useState(() => crypto.randomUUID());
  const [mode, setMode] = useState<"quick" | "bill">("quick");
  const [date, setDate] = useState(initial.date);
  const [partyId, setPartyId] = useState<number | "">(initial.partyId ?? "");
  const [billNo, setBillNo] = useState(initial.billNo);
  const [note, setNote] = useState(initial.note);
  const [accountId, setAccountId] = useState<number | "">(initial.accountId ?? accounts[0]?.id ?? "");
  const [paid, setPaid] = useState(initial.paidAmount);
  const [lines, setLines] = useState<Line[]>(
    initial.lines.length
      ? initial.lines.map((l, i) => ({ key: i, productId: l.productId, qty: l.qty, amount: l.amount, rate: n(l.qty) ? String(r2(n(l.amount) / n(l.qty))) : "" }))
      : [{ key: 0, productId: "", qty: "", rate: "", amount: "" }],
  );
  const unit = (pid: number | "") => findProduct(products, pid)?.unit ?? "";

  const set = (key: number, patch: Partial<Line>) =>
    setLines((ls) =>
      ls.map((l) => {
        if (l.key !== key) return l;
        const nl = { ...l, ...patch };
        // a new item's typed purchase price starts the rate
        if ("productId" in patch && !nl.rate) {
          const pp = findProduct(products, nl.productId)?.purchasePrice;
          if (pp) {
            nl.rate = String(pp);
            if (mode === "bill" && n(nl.qty)) nl.amount = String(r2(n(nl.qty) * pp));
          }
        }
        if (mode === "bill" && ("qty" in patch || "rate" in patch)) nl.amount = String(r2(n(nl.qty) * n(nl.rate)));
        return nl;
      }),
    );
  const total = useMemo(() => r2(lines.reduce((a, l) => a + n(l.amount), 0)), [lines]);
  const due = r2(total - n(paid));

  const payload = JSON.stringify({
    id: initial.id ?? null,
    clientKey: initial.id ? undefined : clientKey,
    date,
    partyId: partyId || null,
    billNo,
    note,
    paidAmount: paid || "0",
    accountId: accountId || null,
    lines: lines.filter((l) => l.productId !== "" || n(l.qty) || n(l.amount)).map((l) => ({ productId: l.productId, groupId: findProduct(products, l.productId)?.groupId ?? null, qty: l.qty, amount: l.amount || "0" })),
  });

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="data" value={payload} />
      <FormMessage state={state} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Date">
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} required />
        </Field>
        <Field label="Supplier (needed if not fully paid)">
          <SearchSelect options={suppliers} value={partyId} onChange={setPartyId} emptyLabel="No supplier / several" placeholder="Search supplier…" ariaLabel="Supplier" add={{ kind: "supplier", label: "supplier" }} />
        </Field>
        <Field label="Bill no. (optional)">
          <input value={billNo} onChange={(e) => setBillNo(e.target.value)} className={inputCls} />
        </Field>
      </div>

      <div className="rounded-xl border border-line bg-white p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold">Products</div>
          <div className="inline-flex rounded-lg border border-line p-0.5 text-sm" role="tablist">
            {(["quick", "bill"] as const).map((m) => (
              <button key={m} type="button" onClick={() => setMode(m)} className={`rounded-md px-3 py-1.5 font-semibold ${mode === m ? "bg-navy text-white" : "text-mute"}`}>
                {m === "quick" ? "Qty + total" : "Qty × rate"}
              </button>
            ))}
          </div>
        </div>
        <div className="space-y-2">
          {lines.map((l) => {
            const avg = n(l.qty) ? n(l.amount) / n(l.qty) : 0;
            return (
              <div key={l.key} className="grid grid-cols-2 gap-2 border-b border-line pb-2 last:border-0 sm:grid-cols-[minmax(0,3fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
                <Field label="Group and item" className="col-span-2 sm:col-span-1">
                  <ProductPicker products={products} value={l.productId} onChange={(id) => set(l.key, { productId: id })} />
                </Field>
                <Field label={`Qty${unit(l.productId) ? " (" + unit(l.productId) + ")" : ""}`}>
                  <input inputMode="decimal" value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} className={`${inputCls} text-right`} />
                </Field>
                {mode === "bill" ? (
                  <Field label="Rate">
                    <input inputMode="decimal" value={l.rate} onChange={(e) => set(l.key, { rate: e.target.value })} className={`${inputCls} text-right`} />
                  </Field>
                ) : (
                  <Field label="Total amount">
                    <input inputMode="decimal" value={l.amount} onChange={(e) => set(l.key, { amount: e.target.value })} className={`${inputCls} text-right`} />
                  </Field>
                )}
                <div className="text-right text-sm sm:pb-2.5">
                  <div className="text-[13px] text-mute">{mode === "bill" ? "Amount" : "Avg rate"}</div>
                  <div className="num font-semibold">{mode === "bill" ? fmt(n(l.amount)) : avg ? fmt(avg) : "–"}</div>
                </div>
                <button
                  type="button"
                  aria-label="Remove line"
                  onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : ls))}
                  className="col-span-2 min-h-9 text-sm text-mute hover:text-bad sm:col-span-1 sm:pb-2.5"
                >
                  Remove
                </button>
              </div>
            );
          })}
        </div>
        <button
          type="button"
          className={`${btnGhost} mt-2`}
          onClick={() => setLines((ls) => [...ls, { key: Math.max(...ls.map((x) => x.key)) + 1, productId: "", qty: "", rate: "", amount: "" }])}
        >
          + Add product
        </button>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Paid now">
          <input inputMode="decimal" value={paid} onChange={(e) => setPaid(e.target.value)} className={`${inputCls} text-right`} />
        </Field>
        <Field label="Paid from">
          <SearchSelect options={accounts} value={accountId} onChange={setAccountId} placeholder="Cash or bank…" ariaLabel="Paid from" add={{ kind: "account", label: "account" }} />
        </Field>
        <div className="flex items-end">
          <button type="button" className={btnGhost} onClick={() => setPaid(String(total))}>
            Paid in full
          </button>
        </div>
      </div>
      <Field label="Note (optional)">
        <input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
      </Field>

      <div className="sticky bottom-24 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-tint p-3 md:bottom-2">
        <div className="text-sm">
          <div>
            Total <span className="num text-lg font-bold">₹{fmt(total)}</span>
          </div>
          <div className={due > 0 ? "text-bad" : "text-mute"}>{due > 0 ? `₹${fmt(due)} goes on the supplier's account` : due < 0 ? "Paid is more than total" : "Fully paid"}</div>
        </div>
        <Submit busy={busy}>Save purchase</Submit>
      </div>
    </form>
  );
}
