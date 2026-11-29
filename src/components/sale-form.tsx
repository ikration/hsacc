"use client";
import { useActionState, useCallback, useState } from "react";
import { saveSale } from "@/lib/actions";
import { FormMessage, Submit, useKeepForm } from "./forms";
import { Field, inputCls, btnGhost, btnPrimary, btnBig, Section, SaveBar, chipBtn } from "./ui";
import { Sheet } from "./sheet";
import { Icon } from "./icons";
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
    initial.lines.length ? initial.lines.map((l, i) => ({ key: i, ...l })) : [],
  );
  const [typed, setTyped] = useState<Record<number, string>>(() => Object.fromEntries(initial.payments.map((p) => [p.accountId, p.amount])));
  // "cash"/"bank": the whole total is received there and follows the total as items change
  const [mode, setMode] = useState<"cash" | "bank" | "credit" | "split">(initial.id ? "split" : wholesale ? "split" : "cash");
  const prod = (pid: number | "") => findProduct(products, pid);

  /** A new item's selling price starts the price; amount follows qty × price unless the amount itself was typed. */
  const patch = (l: Line, p: Partial<Line>): Line => {
    const nl = { ...l, ...p };
    if ("productId" in p) {
      const pr = prod(nl.productId);
      if (pr?.rate && !nl.rate) nl.rate = String(pr.rate);
    }
    if (("qty" in p || "rate" in p || "productId" in p) && n(nl.rate) > 0) nl.amount = String(r2(n(nl.qty) * n(nl.rate)));
    if ("amount" in p && n(nl.qty) > 0) nl.rate = String(r2(n(nl.amount) / n(nl.qty)));
    return nl;
  };
  const [draft, setDraft] = useState<Line | null>(null);
  const [showDiscount, setShowDiscount] = useState(!!n(initial.discount));
  const setD = (p: Partial<Line>) => setDraft((d) => (d ? patch(d, p) : d));
  const openNew = () => setDraft({ key: -1, productId: "", qty: "", rate: "", amount: "" });
  const close = useCallback(() => setDraft(null), []);
  const draftOk = !!draft && draft.productId !== "" && n(draft.qty) > 0;
  const commit = (again: boolean) => {
    if (!draft || !draftOk) return;
    setLines((ls) => (draft.key === -1 ? [...ls, { ...draft, key: Math.max(0, ...ls.map((x) => x.key + 1)) }] : ls.map((l) => (l.key === draft.key ? draft : l))));
    if (again) openNew();
    else setDraft(null);
  };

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
    <button type="button" onClick={() => (m === "split" && setTyped(pay), setMode(m))} className={chipBtn(mode === m)}>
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

  const dp = draft ? prod(draft.productId) : undefined;

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="data" value={payload} />
      <FormMessage state={state} />
      <Section>
        <div className="grid gap-3 sm:grid-cols-[180px_minmax(0,1fr)]">
          <Field label="Date">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} required />
          </Field>
          <Field label={wholesale ? "Customer" : "Customer (only for credit)"}>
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
      </Section>

      <Section title={<>Items{lines.length > 0 && <span className="ml-1.5 rounded-full bg-tint px-2 py-0.5 text-xs text-navy">{lines.length}</span>}</>}>
        {lines.length > 0 && (
          <ul className="-mt-1 mb-3 divide-y divide-line">
            {lines.map((l) => {
              const p = prod(l.productId);
              const short = p && p.stock !== undefined && n(l.qty) > p.stock;
              return (
                <li key={l.key} className="flex items-center gap-2">
                  <button type="button" onClick={() => setDraft({ ...l })} className="flex min-w-0 flex-1 items-center gap-3 py-3 text-left">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{p?.name ?? "Choose item"}</span>
                      <span className="block text-[13px] text-mute">
                        {l.qty || 0} {p?.unit} × ₹{fmt(n(l.rate))}
                        {short && <span className="text-bad"> · only {p!.stock} in stock</span>}
                      </span>
                    </span>
                    <span className="num font-semibold">₹{fmt(n(l.amount))}</span>
                  </button>
                  <button type="button" aria-label="Remove item" title="Remove" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="flex size-9 shrink-0 items-center justify-center rounded-lg text-mute hover:bg-red-50 hover:text-danger">
                    <Icon name="trash" className="size-[18px]" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <button type="button" onClick={openNew} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-navy/30 bg-tint/50 text-[15px] font-semibold text-navy hover:bg-tint">
          <Icon name="plus" className="size-5" strokeWidth={2.2} /> Add item
        </button>
        <div className="mt-4 space-y-1.5 border-t border-line pt-3 text-sm">
          <div className="flex justify-between"><span className="text-mute">Subtotal</span><span className="num">₹{fmt(gross)}</span></div>
          {showDiscount ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-mute">Discount ₹</span>
              <input inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} aria-label="Discount" className={`${inputCls} min-h-9! w-36 text-right`} autoFocus={!n(initial.discount)} />
            </div>
          ) : (
            <button type="button" onClick={() => setShowDiscount(true)} className="text-[13px] font-semibold text-navy">+ Add discount</button>
          )}
          <div className="flex justify-between text-base font-semibold"><span>Total</span><span className="num">₹{fmt(total)}</span></div>
        </div>
      </Section>

      <Section title="Payment">
        <div className="flex flex-wrap gap-2">
          {cash && modeBtn("cash", "Cash")}
          {bank && modeBtn("bank", "Bank / UPI")}
          {modeBtn("credit", "Credit")}
          {modeBtn("split", "Split")}
        </div>
        {mode === "split" && (
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {accounts.map((a) => (
              <Field key={a.id} label={a.name}>
                <input inputMode="decimal" value={pay[a.id] ?? ""} onChange={(e) => setPay((p) => ({ ...p, [a.id]: e.target.value }))} className={`${inputCls} text-right`} />
              </Field>
            ))}
            <Field label="Credit (rest)">
              <div className={`num flex min-h-11 items-center justify-end rounded-[10px] bg-bg px-3 font-semibold ${credit < 0 || (credit > 0 && partyId === "") ? "text-bad" : ""}`}>{fmt(credit)}</div>
            </Field>
          </div>
        )}
        <Field label="Remarks (optional)" className="mt-4">
          <input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
        </Field>
      </Section>

      <SaveBar
        summary={
          <>
            <div className="text-mute">Total <span className="num ml-1 text-xl font-bold text-ink">₹{fmt(total)}</span>{cost > 0 && <span className="ml-2 text-[13px]">profit ≈ ₹{fmt(r2(total - cost))}</span>}</div>
            <div className={`text-[13px] ${credit < 0 || (credit > 0 && partyId === "") ? "text-bad" : "text-mute"}`}>
              {credit < 0 ? "Received is more than the total" : credit > 0 ? (partyId === "" ? `₹${fmt(credit)} unpaid: choose the customer` : `₹${fmt(credit)} on the customer's account`) : total > 0 ? "Fully paid" : "Add items to see the total"}
            </div>
          </>
        }
      >
        <Submit busy={busy} className={btnBig}>{initial.id ? "Save changes" : wholesale ? "Save invoice" : "Save sale"}</Submit>
      </SaveBar>

      <Sheet
        open={!!draft}
        title={draft?.key === -1 ? "Add item" : "Edit item"}
        onClose={close}
        footer={
          <div className="flex gap-2">
            {draft?.key === -1 && <button type="button" disabled={!draftOk} onClick={() => commit(true)} className={`${btnGhost} min-h-12 flex-1`}>Add & next</button>}
            <button type="button" disabled={!draftOk} onClick={() => commit(false)} className={`${btnPrimary} min-h-12 flex-1`}>
              {draft?.key === -1 ? "Add" : "Update"}{draftOk ? ` · ₹${fmt(n(draft!.amount))}` : ""}
            </button>
          </div>
        }
      >
        {draft && (
          <div className="space-y-4">
            <Field label="Group and item">
              <ProductPicker products={products} groups={groups} value={draft.productId} onChange={(id) => setD({ productId: id })} />
            </Field>
            {dp && <div className={`-mt-2 text-[13px] ${dp.stock !== undefined && n(draft.qty) > dp.stock ? "text-bad" : "text-mute"}`}>In stock: {dp.stock ?? 0} {dp.unit}</div>}
            <div className="grid grid-cols-2 gap-3">
              <Field label={`Quantity${dp ? ` (${dp.unit})` : ""}`}>
                <input inputMode="decimal" value={draft.qty} onChange={(e) => setD({ qty: e.target.value })} className={`${inputCls} text-right text-lg`} />
              </Field>
              <Field label="Price (₹)">
                <input inputMode="decimal" value={draft.rate} onChange={(e) => setD({ rate: e.target.value })} className={`${inputCls} text-right text-lg`} />
              </Field>
            </div>
            <Field label="Amount (₹)">
              <input inputMode="decimal" value={draft.amount} onChange={(e) => setD({ amount: e.target.value })} className={`${inputCls} text-right text-lg font-semibold`} />
            </Field>
          </div>
        )}
      </Sheet>
    </form>
  );
}
