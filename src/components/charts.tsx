// Small dashboard charts drawn with plain HTML and CSS (and one SVG ring). No chart library and
// no browser JavaScript: they render on the server and hover tooltips are CSS only.

import Link from "next/link";
import type { ReactNode } from "react";
import { D, fmtMoney, type Decimal } from "@/lib/num";

// Validated together for colour-blind separation on white (dataviz palette check).
// Sales are blue, purchases purple, money in green, money out orange (the app's colour meanings).
export const C = {
  retail: "#7aa7f7",
  wholesale: "#1d4ed8",
  cash: "#0f766e",
  bank: "#2563eb",
  credit: "#c3cad5",
  inCash: "#16a34a",
  inBank: "#86d9a4",
  outCash: "#ea580c",
  outBank: "#fdba8c",
  purchase: "#7c3aed",
  profit: "#15803d",
  cost: "#94a3b8",
  pending: "#f5c56b",
  track: "#eef1f5",
} as const;

/** ₹1.2Cr, ₹4.5L, ₹12k, ₹950 */
export function fmtShort(v: Decimal | number) {
  const n = typeof v === "number" ? v : v.toNumber();
  const a = Math.abs(n), s = n < 0 ? "-₹" : "₹";
  const t = (x: number) => (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1).replace(/\.0$/, "") : x.toFixed(2).replace(/\.?0+$/, ""));
  if (a >= 1e7) return s + t(a / 1e7) + "Cr";
  if (a >= 1e5) return s + t(a / 1e5) + "L";
  if (a >= 1e3) return s + t(a / 1e3) + "k";
  return s + a.toFixed(0);
}

/** Rounds the top of the scale up to 1, 2, 2.5 or 5 × 10^n so the gridlines read well. */
function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

export function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-mute">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          <span className="inline-block size-2.5 rounded-sm" style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

export function ChartCard({ title, sub, right, children, className = "" }: { title: string; sub?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 rounded-xl border border-line bg-white p-4 md:p-5 ${className}`}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          {sub && <div className="mt-0.5 text-[12.5px] text-mute">{sub}</div>}
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

/** A headline figure inside a chart card. */
export function Figure({ label, value, color, tone }: { label: string; value: ReactNode; color?: string; tone?: "good" | "bad" }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5 text-[12px] text-mute">
        {color && <span className="inline-block size-2 rounded-sm" style={{ background: color }} />}
        {label}
      </div>
      <div className={`num text-[17px] font-semibold tracking-tight ${tone === "good" ? "text-good" : tone === "bad" ? "text-bad" : ""}`}>{value}</div>
    </div>
  );
}

type Seg = { name: string; value: Decimal; color: string };
type Col = { label: string; up: Seg[]; down?: Seg[]; extra?: { name: string; value: Decimal }[] };

function Tip({ col, i, n }: { col: Col; i: number; n: number }) {
  const side = i < n / 2 ? "left-0" : "right-0";
  const rows = [...col.up, ...(col.down ?? [])];
  const tot = (s: Seg[]) => s.reduce((a, x) => a.plus(x.value), D(0));
  return (
    <div className={`pointer-events-none absolute bottom-full z-10 mb-1 hidden w-max min-w-40 rounded-lg border border-line bg-white p-2 text-[12px] shadow-lg group-hover:block ${side}`}>
      <div className="mb-1 font-semibold">{col.label}</div>
      {rows.map((s) => (
        <div key={s.name} className="flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-1.5 text-mute">
            <span className="inline-block size-2 rounded-sm" style={{ background: s.color }} />
            {s.name}
          </span>
          <span className="num">{fmtMoney(s.value)}</span>
        </div>
      ))}
      {!col.down && col.up.length > 1 && (
        <div className="mt-1 flex justify-between gap-3 border-t border-line pt-1 font-medium">
          <span>Total</span>
          <span className="num">{fmtMoney(tot(col.up))}</span>
        </div>
      )}
      {col.down && (
        <div className="mt-1 flex justify-between gap-3 border-t border-line pt-1 font-medium">
          <span>Net</span>
          <span className={`num ${tot(col.up).minus(tot(col.down)).isNegative() ? "text-bad" : "text-good"}`}>{fmtMoney(tot(col.up).minus(tot(col.down)))}</span>
        </div>
      )}
      {col.extra?.map((e) => (
        <div key={e.name} className="flex justify-between gap-3 text-mute">
          <span>{e.name}</span>
          <span className="num">{fmtMoney(e.value)}</span>
        </div>
      ))}
    </div>
  );
}

function Stack({ segs, scale, dir }: { segs: Seg[]; scale: number; dir: "up" | "down" }) {
  const total = segs.reduce((a, s) => a + Math.max(0, s.value.toNumber()), 0);
  if (total <= 0) return <div className="h-0" />;
  const shown = segs.filter((s) => s.value.toNumber() > 0);
  return (
    <div
      className={`flex w-full overflow-hidden gap-[2px] ${dir === "up" ? "flex-col-reverse rounded-t-[4px]" : "flex-col rounded-b-[4px]"}`}
      style={{ height: `${Math.max(1.5, (total / scale) * 100)}%` }}
    >
      {shown.map((s) => (
        <div key={s.name} className="min-h-[2px] w-full" style={{ background: s.color, flexGrow: s.value.toNumber(), flexBasis: 0 }} />
      ))}
    </div>
  );
}

/**
 * Columns over time. `up` segments stack upward from the baseline; when any column has `down`
 * segments the baseline moves to the middle and those stack downward (money out).
 */
export function Columns({ cols, height = 190, empty }: { cols: Col[]; height?: number; empty: string }) {
  const sumOf = (s: Seg[] = []) => s.reduce((a, x) => a + Math.max(0, x.value.toNumber()), 0);
  const maxUp = Math.max(0, ...cols.map((c) => sumOf(c.up)));
  const maxDown = Math.max(0, ...cols.map((c) => sumOf(c.down)));
  if (maxUp === 0 && maxDown === 0) return <div className="flex items-center justify-center rounded-lg bg-bg text-sm text-mute" style={{ height }}>{empty}</div>;
  const diverge = cols.some((c) => c.down);
  const top = niceMax(diverge ? Math.max(maxUp, maxDown) : maxUp);
  const n = cols.length;
  const labelAt = new Set([0, Math.floor((n - 1) / 2), n - 1]);
  const ticks = diverge ? [top, top / 2, 0, top / 2, top] : [top, (top * 3) / 4, top / 2, top / 4, 0];
  return (
    <div>
      <div className="flex">
        <div className="relative w-11 shrink-0 text-right text-[11px] text-mute" style={{ height }}>
          {ticks.map((t, i) => (
            <span key={i} className="num absolute right-2 -translate-y-1/2" style={{ top: `${(i / (ticks.length - 1)) * 100}%` }}>
              {diverge && i > (ticks.length - 1) / 2 ? "-" : ""}
              {fmtShort(t)}
            </span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1" style={{ height }}>
          {ticks.map((_, i) => (
            <div key={i} className={`absolute inset-x-0 border-t ${(diverge ? i === 2 : i === ticks.length - 1) ? "border-mute/40" : "border-dashed border-line"}`} style={{ top: `${(i / (ticks.length - 1)) * 100}%` }} />
          ))}
          <div className="absolute inset-0 flex gap-[2px] px-px">
            {cols.map((c, i) => (
              <div key={i} className="group relative flex h-full min-w-0 flex-1 flex-col hover:bg-navy/5">
                {diverge ? (
                  <>
                    <div className="flex h-1/2 items-end"><Stack segs={c.up} scale={top} dir="up" /></div>
                    <div className="flex h-1/2 items-start"><Stack segs={c.down ?? []} scale={top} dir="down" /></div>
                  </>
                ) : (
                  <div className="flex h-full items-end"><Stack segs={c.up} scale={top} dir="up" /></div>
                )}
                <Tip col={c} i={i} n={n} />
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="relative ml-11 mt-1 h-4 text-[11px] text-mute">
        {[...labelAt].map((i) => (
          <span key={i} className={`absolute whitespace-nowrap ${i === 0 ? "left-0" : i === n - 1 ? "right-0" : "left-1/2 -translate-x-1/2"}`}>
            {cols[i].label}
          </span>
        ))}
      </div>
    </div>
  );
}

/** A ring split into parts, with the total in the middle. */
export function Donut({ parts, center, size = 132 }: { parts: Seg[]; center: ReactNode; size?: number }) {
  const total = parts.reduce((a, p) => a + Math.max(0, p.value.toNumber()), 0);
  const r = 42, w = 14, len = 2 * Math.PI * r, gap = total > 0 && parts.filter((p) => p.value.toNumber() > 0).length > 1 ? 1.5 : 0;
  let at = 0;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox="0 0 100 100" width={size} height={size} className="-rotate-90" role="img" aria-label="Breakdown">
        <circle cx="50" cy="50" r={r} fill="none" stroke={C.track} strokeWidth={w} />
        {total > 0 &&
          parts.map((p) => {
            const v = Math.max(0, p.value.toNumber());
            if (!v) return null;
            const l = (v / total) * len;
            const el = (
              <circle key={p.name} cx="50" cy="50" r={r} fill="none" stroke={p.color} strokeWidth={w} strokeDasharray={`${Math.max(0.5, l - gap)} ${len}`} strokeDashoffset={-at}>
                <title>{`${p.name}: ${fmtMoney(p.value)} (${((v / total) * 100).toFixed(0)}%)`}</title>
              </circle>
            );
            at += l;
            return el;
          })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{center}</div>
    </div>
  );
}

/** Horizontal bars on one shared scale. Negative values show their figure in red with no bar. */
export function Bars({ rows, empty, max }: { rows: { label: string; value: Decimal; color: string; href?: string; note?: ReactNode; inner?: { value: Decimal; color: string; name: string } }[]; empty: string; max?: number }) {
  if (rows.length === 0) return <p className="rounded-lg bg-bg px-3 py-6 text-center text-sm text-mute">{empty}</p>;
  const top = max ?? Math.max(1, ...rows.map((r) => r.value.toNumber()));
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => {
        const v = r.value.toNumber();
        const body = (
          <>
            <div className="mb-1 flex items-baseline justify-between gap-2 text-[13px]">
              <span className="truncate">{r.label}</span>
              <span className={`num shrink-0 font-medium ${v < 0 ? "text-bad" : ""}`}>
                {fmtMoney(r.value)}
                {r.note && <span className="ml-1.5 font-normal text-mute">{r.note}</span>}
              </span>
            </div>
            <div className="relative h-2 overflow-hidden rounded-full bg-[#eef1f5]">
              {v > 0 && <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.max(1, (v / top) * 100)}%`, background: r.color }} />}
              {r.inner && r.inner.value.toNumber() > 0 && (
                <div className="absolute inset-y-0 left-0 rounded-full ring-2 ring-white" style={{ width: `${Math.max(1, (r.inner.value.toNumber() / top) * 100)}%`, background: r.inner.color }} />
              )}
            </div>
          </>
        );
        return (
          <li key={r.label} title={r.inner ? `${r.label}: sales ${fmtMoney(r.value)}, ${r.inner.name.toLowerCase()} ${fmtMoney(r.inner.value)}` : `${r.label}: ${fmtMoney(r.value)}`}>
            {r.href ? <Link href={r.href} className="block rounded-md hover:bg-bg">{body}</Link> : body}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Side-by-side columns per period (e.g. retail and wholesale sales per month), oldest on the left,
 * every label shown. `href` makes a period clickable (e.g. pick that month).
 */
export function PairColumns({ cols, height = 200, empty }: { cols: { label: string; href?: string; active?: boolean; bars: Seg[]; note?: string }[]; height?: number; empty: string }) {
  const top = niceMax(Math.max(0, ...cols.flatMap((c) => c.bars.map((b) => b.value.toNumber()))));
  if (cols.every((c) => c.bars.every((b) => b.value.toNumber() <= 0))) return <div className="flex items-center justify-center rounded-lg bg-bg text-sm text-mute" style={{ height }}>{empty}</div>;
  const ticks = [top, top / 2, 0];
  const n = cols.length;
  return (
    <div>
      <div className="flex">
        <div className="relative w-11 shrink-0 text-right text-[11px] text-mute" style={{ height }}>
          {ticks.map((t, i) => (
            <span key={i} className="num absolute right-2 -translate-y-1/2" style={{ top: `${(i / (ticks.length - 1)) * 100}%` }}>{fmtShort(t)}</span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1" style={{ height }}>
          {ticks.map((_, i) => (
            <div key={i} className={`absolute inset-x-0 border-t ${i === ticks.length - 1 ? "border-mute/40" : "border-dashed border-line"}`} style={{ top: `${(i / (ticks.length - 1)) * 100}%` }} />
          ))}
          <div className="absolute inset-0 flex gap-1 px-px">
            {cols.map((c, i) => {
              const body = (
                <>
                  <div className="flex h-full items-end justify-center gap-[2px]">
                    {c.bars.map((b) => (
                      <div key={b.name} className="w-full max-w-5 rounded-t-[3px]" style={{ height: `${b.value.toNumber() > 0 ? Math.max(1, (b.value.toNumber() / top) * 100) : 0}%`, background: b.color }} />
                    ))}
                  </div>
                  <Tip col={{ label: c.label + (c.note ? ` · ${c.note}` : ""), up: c.bars }} i={i} n={n} />
                </>
              );
              const cls = `group relative h-full min-w-0 flex-1 rounded-t-md ${c.active ? "bg-navy/8" : "hover:bg-navy/5"}`;
              return c.href ? <Link key={i} href={c.href} scroll={false} className={cls}>{body}</Link> : <div key={i} className={cls}>{body}</div>;
            })}
          </div>
        </div>
      </div>
      <div className="ml-11 mt-1 flex gap-1 px-px text-[10.5px] text-mute">
        {cols.map((c, i) => (
          <span key={i} className={`min-w-0 flex-1 truncate text-center ${c.active ? "font-semibold text-ink" : ""} ${n > 12 && i % 2 ? "invisible" : ""}`}>{c.label}</span>
        ))}
      </div>
    </div>
  );
}
