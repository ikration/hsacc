"use client";
import { useActionState, useCallback, useMemo, useState } from "react";
import { savePurchase } from "@/lib/actions";
import { FormMessage, Submit, useKeepForm } from "./forms";
import { Field, inputCls, btnGhost, btnPrimary, btnBig, Section, SaveBar, chipBtn, segWrap, segBtn } from "./ui";
import { Sheet } from "./sheet";
import { Icon } from "./icons";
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
  /** freight / transportation on the bill, added to the total */
  freight: string;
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
  const [freight, setFreight] = useState(initial.freight);
  const [showFreight, setShowFreight] = useState(!!n(initial.freight));
  const [lines, setLines] = useState<Line[]>(
    initial.lines.length
      ? initial.lines.map((l, i) => ({ key: i, productId: l.productId, qty: l.qty, amount: l.amount, rate: n(l.qty) ? String(r2(n(l.amount) / n(l.qty))) : "" }))
      : [],
  );
  // the item being added or edited in the popup (key -1 = a new one)
  const [draft, setDraft] = useState<Line | null>(null);
  const unit = (pid: number | "") => findProduct(products, pid)?.unit ?? "";

  /** Applies a change to a line: a new item's purchase price starts the rate; qty × rate gives the amount. */
  const patch = (l: Line, p: Partial<Line>): Line => {
    const nl = { ...l, ...p };
    if ("productId" in p && !nl.rate) {
      const pp = findProduct(products, nl.productId)?.purchasePrice;
      if (pp) {
        nl.rate = String(pp);
        if (mode === "bill" && n(nl.qty)) nl.amount = String(r2(n(nl.qty) * pp));
      }
    }
    if (mode === "bill" && ("qty" in p || "rate" in p)) nl.amount = String(r2(n(nl.qty) * n(nl.rate)));
    return nl;
  };
  const setD = (p: Partial<Line>) => setDraft((d) => (d ? patch(d, p) : d));
  const openNew = () => setDraft({ key: -1, productId: "", qty: "", rate: "", amount: "" });
  const close = useCallback(() => setDraft(null), []);
  const commit = (again: boolean) => {
    if (!draft || draft.productId === "" || !(n(draft.qty) > 0)) return;
    setLines((ls) => (draft.key === -1 ? [...ls, { ...draft, key: Math.max(0, ...ls.map((x) => x.key + 1)) }] : ls.map((l) => (l.key === draft.key ? draft : l))));
    if (again) openNew();
    else setDraft(null);
  };
  const goods = useMemo(() => r2(lines.reduce((a, l) => a + n(l.amount), 0)), [lines]);
  const total = r2(goods + n(freight));
  const due = r2(total - n(paid));

  const payload = JSON.stringify({
    id: initial.id ?? null,
    clientKey: initial.id ? undefined : clientKey,
    date,
    partyId: partyId || null,
    billNo,
    note,
    paidAmount: paid || "0",
    freight: freight || "0",
    accountId: accountId || null,
    lines: lines.filter((l) => l.productId !== "" || n(l.qty) || n(l.amount)).map((l) => ({ productId: l.productId, groupId: findProduct(products, l.productId)?.groupId ?? null, qty: l.qty, amount: l.amount || "0" })),
  });
  const dp = draft ? findProduct(products, draft.productId) : undefined;
  const draftOk = !!draft && draft.productId !== "" && n(draft.qty) > 0;

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="data" value={payload} />
      <FormMessage state={state} />
      <Section>
        <div className="grid gap-3 sm:grid-cols-[180px_minmax(0,1fr)_200px]">
          <Field label="Date">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} required />
          </Field>
          <Field label="Party">
            <SearchSelect options={suppliers} value={partyId} onChange={setPartyId} emptyLabel="No party / several" placeholder="Search party (name or mobile)…" ariaLabel="Party" add={{ kind: "supplier", label: "party" }} />
          </Field>
          <Field label="Bill no. (optional)">
            <input value={billNo} onChange={(e) => setBillNo(e.target.value)} className={inputCls} />
          </Field>
        </div>
      </Section>

      <Section title={<>Items{lines.length > 0 && <span className="ml-1.5 rounded-full bg-tint px-2 py-0.5 text-xs text-navy">{lines.length}</span>}</>}>
        {lines.length > 0 && (
          <ul className="-mt-1 mb-3 divide-y divide-line">
            {lines.map((l) => {
              const p = findProduct(products, l.productId);
              return (
                <li key={l.key} className="flex items-center gap-2">
                  <button type="button" onClick={() => setDraft({ ...l })} className="flex min-w-0 flex-1 items-center gap-3 py-3 text-left">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{p?.name ?? "Choose item"}</span>
                      <span className="block text-[13px] text-mute">
                        {p?.group ? `${p.group} · ` : ""}
                        {l.qty || 0} {unit(l.productId)}
                        {n(l.qty) ? ` × ₹${fmt(n(l.amount) / n(l.qty))}` : ""}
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
          {showFreight && <div className="flex justify-between"><span className="text-mute">Items</span><span className="num">₹{fmt(goods)}</span></div>}
          {showFreight ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-mute">Freight / transport ₹</span>
              <input inputMode="decimal" value={freight} onChange={(e) => setFreight(e.target.value)} aria-label="Freight" className={`${inputCls} min-h-9! w-36 text-right`} autoFocus={!n(initial.freight)} />
            </div>
          ) : (
            <button type="button" onClick={() => setShowFreight(true)} className="text-[13px] font-semibold text-navy">+ Add freight / transport</button>
          )}
          <div className="flex justify-between text-base font-semibold"><span>Total</span><span className="num">₹{fmt(total)}</span></div>
        </div>
      </Section>

      <Section title="Payment">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Paid now (₹)">
            <div className="flex gap-2">
              <input inputMode="decimal" value={paid} onChange={(e) => setPaid(e.target.value)} placeholder="0" className={`${inputCls} text-right text-lg font-semibold`} />
              <button type="button" className={`${btnGhost} min-h-11 shrink-0`} onClick={() => setPaid(String(total))}>Full</button>
            </div>
          </Field>
          <Field label="Paid from">
            {accounts.length <= 4 ? (
              <div className="flex flex-wrap gap-2">
                {accounts.map((a) => (
                  <button key={a.id} type="button" onClick={() => setAccountId(a.id)} className={chipBtn(accountId === a.id)}>{a.name}</button>
                ))}
              </div>
            ) : (
              <SearchSelect options={accounts} value={accountId} onChange={setAccountId} placeholder="Cash or bank…" ariaLabel="Paid from" add={{ kind: "account", label: "payment method" }} />
            )}
          </Field>
        </div>
        <Field label="Note (optional)" className="mt-3">
          <input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
        </Field>
      </Section>

      <SaveBar
        summary={
          <>
            <div className="text-mute">Total <span className="num ml-1 text-xl font-bold text-ink">₹{fmt(total)}</span></div>
            <div className={`text-[13px] ${due > 0 ? "text-bad" : "text-mute"}`}>{due > 0 ? `₹${fmt(due)} on credit` : due < 0 ? "Paid is more than total" : total > 0 ? "Fully paid" : "Add items to see the total"}</div>
          </>
        }
      >
        <Submit busy={busy} className={btnBig}>Save purchase</Submit>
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
              <ProductPicker products={products} value={draft.productId} onChange={(id) => setD({ productId: id })} />
            </Field>
            <div className={segWrap} role="tablist">
              {(["quick", "bill"] as const).map((m) => (
                <button key={m} type="button" onClick={() => setMode(m)} className={segBtn(mode === m)}>
                  {m === "quick" ? "Qty + total" : "Qty × rate"}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label={`Quantity${dp?.unit ? " (" + dp.unit + ")" : ""}`}>
                <input inputMode="decimal" value={draft.qty} onChange={(e) => setD({ qty: e.target.value })} className={`${inputCls} text-right text-lg`} />
              </Field>
              {mode === "bill" ? (
                <Field label="Rate (₹)">
                  <input inputMode="decimal" value={draft.rate} onChange={(e) => setD({ rate: e.target.value })} className={`${inputCls} text-right text-lg`} />
                </Field>
              ) : (
                <Field label="Total amount (₹)">
                  <input inputMode="decimal" value={draft.amount} onChange={(e) => setD({ amount: e.target.value })} className={`${inputCls} text-right text-lg`} />
                </Field>
              )}
            </div>
            <div className="flex items-center justify-between rounded-xl bg-bg px-4 py-3">
              <span className="text-sm text-mute">{mode === "bill" ? "Amount" : "Average rate"}</span>
              <span className="num text-lg font-semibold">
                {mode === "bill" ? `₹${fmt(n(draft.amount))}` : n(draft.qty) ? `₹${fmt(n(draft.amount) / n(draft.qty))}` : "–"}
              </span>
            </div>
          </div>
        )}
      </Sheet>
    </form>
  );
}
