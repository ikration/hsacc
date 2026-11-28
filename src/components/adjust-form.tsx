"use client";
import { useActionState, useState } from "react";
import { saveAdjustment } from "@/lib/actions";
import { FormMessage, Submit } from "./forms";
import { Field, inputCls, btnGhost } from "./ui";
import { ProductPicker, type ProductOpt } from "./product-picker";

type Mode = "ADJUSTMENT" | "COUNT" | "OPENING_STOCK";
type Line = { key: number; productId: number | ""; qty: string; amount: string; reason: string; counted: string };
const REASONS = ["Stock count difference", "Damaged", "Own use", "Returned to supplier", "Customer return", "Other"];
const n = (s: string) => (s.trim() === "" || isNaN(Number(s)) ? 0 : Number(s));

export type AdjustInitial = { id?: number; type: "ADJUSTMENT" | "OPENING_STOCK"; date: string; note: string; lines: { productId: number; qty: string; amount: string; reason: string }[] };

export function AdjustForm({
  products,
  stock,
  initial,
  isOwner,
}: {
  products: ProductOpt[];
  stock: Record<number, number>;
  initial: AdjustInitial;
  isOwner: boolean;
}) {
  const [state, action] = useActionState(saveAdjustment, undefined);
  const [clientKey] = useState(() => crypto.randomUUID());
  const [mode, setMode] = useState<Mode>(initial.type);
  const [date, setDate] = useState(initial.date);
  const [note, setNote] = useState(initial.note);
  const [lines, setLines] = useState<Line[]>(
    initial.lines.length
      ? initial.lines.map((l, i) => ({ key: i, ...l, counted: "" }))
      : [{ key: 0, productId: "", qty: "", amount: "", reason: REASONS[0], counted: "" }],
  );
  const set = (key: number, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const unit = (pid: number | "") => products.find((p) => p.id === pid)?.unit ?? "";

  const outLines = lines
    .filter((l) => l.productId !== "")
    .map((l) => {
      if (mode === "COUNT") {
        const diff = Math.round((n(l.counted) - (stock[l.productId as number] ?? 0)) * 1000) / 1000;
        return { productId: l.productId, qty: String(diff), amount: "0", reason: "Stock count: counted " + l.counted };
      }
      return { productId: l.productId, qty: l.qty || "0", amount: l.amount || "0", reason: mode === "OPENING_STOCK" ? "Opening stock" : l.reason };
    })
    .filter((l) => mode !== "COUNT" || Number(l.qty) !== 0)
    .map((l) => ({ ...l, groupId: products.find((p) => p.id === l.productId)?.groupId ?? null }));

  const payload = JSON.stringify({
    id: initial.id ?? null,
    clientKey: initial.id ? undefined : clientKey,
    type: mode === "OPENING_STOCK" ? "OPENING_STOCK" : "ADJUSTMENT",
    date,
    note,
    lines: outLines,
  });

  const modes: { m: Mode; label: string }[] = [
    { m: "ADJUSTMENT", label: "Adjust qty" },
    { m: "COUNT", label: "Stock count" },
    ...(isOwner ? [{ m: "OPENING_STOCK" as Mode, label: "Opening stock" }] : []),
  ];

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="data" value={payload} />
      <FormMessage state={state} />
      {!initial.id && (
        <div className="inline-flex flex-wrap rounded-xl border border-line bg-white p-1">
          {modes.map(({ m, label }) => (
            <button key={m} type="button" onClick={() => setMode(m)} className={`min-h-10 rounded-lg px-4 text-sm font-semibold ${mode === m ? "bg-navy text-white" : "text-mute"}`}>
              {label}
            </button>
          ))}
        </div>
      )}
      <p className="text-sm text-mute">
        {mode === "ADJUSTMENT" && "Add (+) or remove (−) quantity with a reason. It is valued at the product's average cost."}
        {mode === "COUNT" && "Type the quantity you actually counted. The difference from the portal's figure is posted as an adjustment."}
        {mode === "OPENING_STOCK" && "Starting quantity and its total value, entered once at go-live (or for a new product)."}
      </p>
      <Field label="Date" className="max-w-xs">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} required />
      </Field>
      <div className="space-y-2 rounded-xl border border-line bg-white p-3">
        {lines.map((l) => {
          const sys = l.productId !== "" ? stock[l.productId] ?? 0 : 0;
          return (
            <div key={l.key} className="grid grid-cols-2 gap-2 border-b border-line pb-2 last:border-0 sm:grid-cols-[minmax(0,3fr)_minmax(0,1fr)_minmax(0,1.3fr)_auto] sm:items-end">
              <Field label="Group and item" className="col-span-2 sm:col-span-1">
                <ProductPicker products={products} value={l.productId} onChange={(id) => set(l.key, { productId: id })} />
              </Field>
              {mode === "COUNT" ? (
                <>
                  <Field label={`Counted (${unit(l.productId)})`}>
                    <input inputMode="decimal" value={l.counted} onChange={(e) => set(l.key, { counted: e.target.value })} className={`${inputCls} text-right`} />
                  </Field>
                  <div className="text-sm sm:pb-2.5">
                    <span className="text-mute">Portal: </span>
                    <span className="num">{sys}</span>
                    {l.counted !== "" && (
                      <span className={`num ml-2 font-semibold ${n(l.counted) - sys < 0 ? "text-bad" : "text-good"}`}>
                        {n(l.counted) - sys >= 0 ? "+" : ""}
                        {Math.round((n(l.counted) - sys) * 1000) / 1000}
                      </span>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <Field label={`Qty ${mode === "ADJUSTMENT" ? "(+ / −)" : ""} ${unit(l.productId)}`}>
                    <input inputMode="decimal" value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} className={`${inputCls} text-right`} />
                  </Field>
                  {mode === "OPENING_STOCK" ? (
                    <Field label="Total value (₹)">
                      <input inputMode="decimal" value={l.amount} onChange={(e) => set(l.key, { amount: e.target.value })} className={`${inputCls} text-right`} />
                    </Field>
                  ) : (
                    <Field label="Reason">
                      <select value={l.reason} onChange={(e) => set(l.key, { reason: e.target.value })} className={inputCls}>
                        {[...new Set([...REASONS, l.reason])].map((r) => (
                          <option key={r}>{r}</option>
                        ))}
                      </select>
                    </Field>
                  )}
                </>
              )}
              <button type="button" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : ls))} className="min-h-9 text-sm text-mute hover:text-bad sm:pb-2.5">
                Remove
              </button>
            </div>
          );
        })}
        <button
          type="button"
          className={btnGhost}
          onClick={() => setLines((ls) => [...ls, { key: Math.max(...ls.map((x) => x.key)) + 1, productId: "", qty: "", amount: "", reason: REASONS[0], counted: "" }])}
        >
          + Add product
        </button>
      </div>
      <Field label="Note">
        <input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
      </Field>
      <Submit>Save</Submit>
    </form>
  );
}
