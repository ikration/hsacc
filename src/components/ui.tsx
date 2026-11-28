import Link from "next/link";
import type { ReactNode } from "react";

export function PageHead({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
        {sub && <div className="text-sm text-mute">{sub}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2 no-print">{actions}</div>}
    </div>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-xl border border-line bg-white p-4 ${className}`}>{children}</div>;
}

export function Stat({ label, value, sub, tone, href }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "good" | "bad" | "tint"; href?: string }) {
  const inner = (
    <div className={`h-full rounded-xl border p-3.5 ${tone === "tint" ? "border-transparent bg-tint" : "border-line bg-white"}`}>
      <div className="text-[13px] text-mute">{label}</div>
      <div className={`num text-[22px] font-semibold tracking-tight ${tone === "good" ? "text-good" : tone === "bad" ? "text-bad" : ""}`}>{value}</div>
      {sub && <div className="text-[13px] text-mute">{sub}</div>}
    </div>
  );
  return href ? (
    <Link href={href} className="block hover:opacity-90">
      {inner}
    </Link>
  ) : (
    inner
  );
}

const btn = "inline-flex min-h-10 items-center justify-center gap-1 rounded-lg px-3.5 text-sm font-semibold transition disabled:opacity-50";
export const btnPrimary = `${btn} bg-navy text-white hover:bg-navy-dark`;
export const btnBrand = `${btn} bg-brand text-white hover:opacity-90`;
export const btnGhost = `${btn} border border-line bg-white text-ink hover:bg-tint`;
export const btnDanger = `${btn} border border-bad/30 bg-white text-bad hover:bg-red-50`;

export function LinkButton({ href, children, kind = "ghost" }: { href: string; children: ReactNode; kind?: "primary" | "brand" | "ghost" }) {
  return (
    <Link href={href} className={kind === "primary" ? btnPrimary : kind === "brand" ? btnBrand : btnGhost}>
      {children}
    </Link>
  );
}

export const inputCls = "w-full min-h-11 rounded-lg border border-line bg-white px-3 py-2 outline-none focus:border-navy focus:ring-2 focus:ring-navy/15";
export const labelCls = "mb-1 block text-[13px] text-mute";

export function Field({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className={labelCls}>{label}</span>
      {children}
    </label>
  );
}

export function Tag({ children, tone = "navy" }: { children: ReactNode; tone?: "navy" | "brand" | "bad" | "good" | "mute" }) {
  const c = {
    navy: "bg-tint text-navy",
    brand: "bg-orange-50 text-brand",
    bad: "bg-red-50 text-bad",
    good: "bg-green-50 text-good",
    mute: "bg-gray-100 text-mute",
  }[tone];
  return <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${c}`}>{children}</span>;
}

export function Table({ head, children, foot }: { head: ReactNode; children: ReactNode; foot?: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-white">
      <table className="w-full border-collapse text-sm">
        <thead className="text-left text-[13px] text-mute">{head}</thead>
        <tbody className="[&>tr]:border-t [&>tr]:border-line [&_td]:px-3 [&_td]:py-2">{children}</tbody>
        {foot && <tfoot className="border-t-2 border-line font-semibold [&_td]:px-3 [&_td]:py-2">{foot}</tfoot>}
      </table>
    </div>
  );
}
export const th = "px-3 py-2 font-medium";
export const thR = "px-3 py-2 font-medium text-right";

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-dashed border-line bg-white p-8 text-center text-mute">{children}</div>;
}

export function Notice({ tone = "good", children }: { tone?: "good" | "bad" | "info"; children: ReactNode }) {
  const c = tone === "good" ? "border-green-200 bg-green-50 text-good" : tone === "bad" ? "border-red-200 bg-red-50 text-bad" : "border-blue-200 bg-tint text-navy";
  return <div className={`mb-3 rounded-lg border px-3 py-2 text-sm ${c}`}>{children}</div>;
}

export function SubNav({ items, active }: { items: { href: string; label: string }[]; active: string }) {
  return (
    <div className="no-print mb-3 flex gap-1 border-b border-line text-sm">
      {items.map((i) => (
        <Link key={i.href} href={i.href} className={`-mb-px border-b-2 px-3 py-2 font-medium ${i.href === active ? "border-navy text-navy" : "border-transparent text-mute hover:text-ink"}`}>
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
