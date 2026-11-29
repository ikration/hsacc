import Link from "next/link";
import type { ReactNode } from "react";

// ---------- page structure ----------

export function PageHead({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-x-3 gap-y-3">
      <div className="min-w-0">
        <h1 className="text-[22px] font-semibold tracking-tight md:text-2xl">{title}</h1>
        {sub && <div className="mt-0.5 text-sm text-mute">{sub}</div>}
      </div>
      {actions && <div className="no-print flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-xl border border-line bg-white p-4 md:p-5 ${className}`}>{children}</div>;
}

/** A titled block of a form or page: one white panel with a short heading. */
export function Section({ title, right, children, className = "" }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-line bg-white p-4 md:p-5 ${className}`}>
      {(title || right) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title && <h2 className="text-[15px] font-semibold">{title}</h2>}
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

const TONE = { good: "text-good", bad: "text-bad", sale: "text-sale", purchase: "text-purchase" } as const;
type Tone = keyof typeof TONE | "tint";

/** One figure. Inside <Stats> it has no box of its own; alone it sits in a light panel. */
export function Stat({ label, value, sub, tone, href, bare }: { label: string; value: ReactNode; sub?: ReactNode; tone?: Tone; href?: string; bare?: boolean }) {
  const inner = (
    <div className={`stat h-full min-w-0 ${bare ? "px-4 py-3" : "rounded-xl border border-line bg-white px-4 py-3"}`}>
      <div className="truncate text-[12.5px] text-mute">{label}</div>
      <div className={`num mt-0.5 truncate text-[19px] font-semibold tracking-tight md:text-xl ${tone && tone !== "tint" ? TONE[tone] : ""}`}>{value}</div>
      {sub && <div className="mt-0.5 truncate text-[12.5px] text-mute">{sub}</div>}
    </div>
  );
  return href ? (
    <Link href={href} className="block transition-colors hover:bg-bg">
      {inner}
    </Link>
  ) : (
    inner
  );
}

/** A row of figures in one panel, split by hairlines (2 per row on phones). */
export function Stats({ children, cols = 4 }: { children: ReactNode; cols?: 2 | 3 | 4 | 5 }) {
  return <div className={statsRow(cols)}>{children}</div>;
}
export const statsRow = (cols: 2 | 3 | 4 | 5 = 4) =>
  `stats-row mb-4 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line ${{ 2: "lg:grid-cols-2", 3: "lg:grid-cols-3", 4: "lg:grid-cols-4", 5: "lg:grid-cols-5" }[cols]} [&>*]:bg-white max-lg:[&>*:last-child:nth-child(odd)]:col-span-2`;

// ---------- buttons ----------

const btn = "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-[10px] px-4 text-sm font-semibold transition-colors disabled:opacity-50 whitespace-nowrap";
export const btnPrimary = `${btn} bg-navy text-white hover:bg-navy-dark`;
export const btnBrand = btnPrimary;
export const btnGhost = `${btn} border border-line bg-white text-ink hover:bg-bg`;
export const btnDanger = `${btn} border border-danger/30 bg-white text-danger hover:bg-red-50`;
/** Wide button for the main action of a screen (Save). */
export const btnBig = `${btnPrimary} min-h-12 px-6 text-[15px]`;

export function LinkButton({ href, children, kind = "ghost" }: { href: string; children: ReactNode; kind?: "primary" | "brand" | "ghost" }) {
  return (
    <Link href={href} className={kind === "ghost" ? btnGhost : btnPrimary}>
      {children}
    </Link>
  );
}

// ---------- form fields ----------

export const inputCls = "w-full min-h-11 rounded-[10px] border border-[#d8dde5] bg-white px-3 py-2 outline-none transition-colors focus:border-navy focus:ring-3 focus:ring-navy/12 disabled:bg-bg";
export const labelCls = "mb-1.5 block text-[13px] font-medium text-mute";

export function Field({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className={labelCls}>{label}</span>
      {children}
    </label>
  );
}

/** Segmented choice (two or three options side by side). */
export const segWrap = "inline-flex rounded-[10px] bg-[#eef0f3] p-1 text-sm";
export const segBtn = (on: boolean) => `min-h-9 rounded-lg px-3.5 font-semibold transition-colors ${on ? "bg-white text-ink shadow-[0_1px_2px_rgba(16,24,40,.12)]" : "text-mute hover:text-ink"}`;
/** Pill for picking one of a few things (accounts, narrations). */
export const chipBtn = (on: boolean) => `min-h-10 rounded-full border px-4 text-sm font-semibold transition-colors ${on ? "border-navy bg-tint text-navy" : "border-line bg-white text-ink hover:bg-bg"}`;

/**
 * The bar at the bottom of an entry form with the total and the Save button. It stays on screen
 * while scrolling (and above the phone keyboard), full width on phones.
 */
export function SaveBar({ children, summary }: { children: ReactNode; summary?: ReactNode }) {
  return (
    <div className="no-print sticky bottom-0 z-20 -mx-4 border-t border-line bg-white/95 px-4 pt-3 pb-[calc(12px+env(safe-area-inset-bottom,0px))] backdrop-blur md:static md:mx-0 md:rounded-xl md:border md:p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {summary && <div className="min-w-0 flex-1 text-sm">{summary}</div>}
        <div className="flex flex-1 justify-end gap-2 sm:flex-none [&>*]:flex-1 sm:[&>*]:flex-none">{children}</div>
      </div>
    </div>
  );
}

// ---------- lists ----------

export function Tag({ children, tone = "navy" }: { children: ReactNode; tone?: "navy" | "brand" | "bad" | "good" | "mute" | "sale" | "purchase" }) {
  const c = {
    navy: "bg-tint text-navy",
    brand: "bg-orange-50 text-orange-700",
    bad: "bg-orange-50 text-bad",
    good: "bg-green-50 text-good",
    mute: "bg-gray-100 text-mute",
    sale: "bg-blue-50 text-sale",
    purchase: "bg-violet-50 text-purchase",
  }[tone];
  return <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${c}`}>{children}</span>;
}

/**
 * A table. Pass `mobile` (usually an <MList>) to show clean rows instead of the table on phones;
 * `stack` folds each table row into two lines on phones; otherwise the table scrolls sideways.
 */
export function Table({ head, children, foot, mobile, stack }: { head: ReactNode; children: ReactNode; foot?: ReactNode; mobile?: ReactNode; stack?: boolean }) {
  return (
    <>
    {mobile && <div className="md:hidden">{mobile}</div>}
    <div className={`overflow-x-auto rounded-xl border border-line bg-white ${mobile ? "hidden md:block" : ""}`}>
      <table className={`${stack ? "rtable" : ""} w-full border-collapse text-sm`}>
        <thead className="border-b border-line bg-[#fafbfc] text-left text-[12px] text-mute">{head}</thead>
        <tbody className="[&>tr]:border-t [&>tr]:border-line [&>tr:first-child]:border-t-0 [&>tr:hover]:bg-[#fafbfc] [&_td]:px-3 [&_td]:py-2.5">{children}</tbody>
        {foot && <tfoot className="border-t border-line bg-[#fafbfc] font-semibold [&_td]:px-3 [&_td]:py-2.5">{foot}</tfoot>}
      </table>
    </div>
    </>
  );
}

/** Phone list: one panel, rows split by hairlines. */
export function MList({ children }: { children: ReactNode }) {
  return <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-white">{children}</ul>;
}
/** Phone list row: title and a short line under it on the left, the amount (and a tag) on the right. */
export function MRow({ href, title, sub, amount, tone, tag, off }: { href?: string; title: ReactNode; sub?: ReactNode; amount?: ReactNode; tone?: "good" | "bad" | "sale" | "purchase"; tag?: ReactNode; off?: boolean }) {
  const body = (
    <div className={`flex items-center gap-3 px-4 py-3 ${off ? "opacity-55 line-through" : ""}`}>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] font-medium">{title}</div>
        {sub && <div className="truncate text-[12.5px] text-mute">{sub}</div>}
      </div>
      <div className="shrink-0 text-right">
        {amount !== undefined && <div className={`num text-[15px] font-semibold ${tone ? TONE[tone] : ""}`}>{amount}</div>}
        {tag && <div className="mt-0.5">{tag}</div>}
      </div>
    </div>
  );
  return <li>{href ? <Link href={href} className="block active:bg-bg">{body}</Link> : body}</li>;
}
export const th = "px-3 py-2.5 font-medium";
export const thR = "px-3 py-2.5 font-medium text-right";

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-dashed border-[#d8dde5] bg-white px-6 py-10 text-center text-sm text-mute">{children}</div>;
}

export function Notice({ tone = "good", children }: { tone?: "good" | "bad" | "info"; children: ReactNode }) {
  const c = tone === "good" ? "bg-green-50 text-good" : tone === "bad" ? "bg-red-50 text-danger" : "bg-tint text-navy";
  return <div className={`mb-4 rounded-[10px] px-3.5 py-2.5 text-sm ${c}`}>{children}</div>;
}

export function SubNav({ items, active }: { items: { href: string; label: string }[]; active: string }) {
  return (
    <div className="no-print mb-4 flex gap-1 overflow-x-auto border-b border-line text-sm">
      {items.map((i) => (
        <Link key={i.href} href={i.href} className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 font-medium ${i.href === active ? "border-navy text-navy" : "border-transparent text-mute hover:text-ink"}`}>
          {i.label}
        </Link>
      ))}
    </div>
  );
}
export const PURCHASE_TABS = [
  { href: "/purchases", label: "Purchases" },
  { href: "/stock", label: "Inventory" },
];
