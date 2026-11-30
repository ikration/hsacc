"use client";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { inputCls } from "./ui";

/** Month selector (no day dates): changing it opens the page for that month at once. */
export function MonthPicker({ base, month, months, options, counts, param = "month" }: { base: string; month: string; months?: number; options: { value: string; label: string }[]; counts?: number[]; param?: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const go = (m: string, n?: number) => {
    const u = new URL(base, "http://x");
    u.searchParams.set(param, m);
    if (n) u.searchParams.set("months", String(n));
    start(() => router.push(u.pathname + "?" + u.searchParams.toString(), { scroll: false }));
  };
  return (
    <div className={`no-print flex flex-wrap items-end gap-2 ${busy ? "opacity-60" : ""}`}>
      <label className="flex flex-col text-[13px] text-mute">
        Month
        <select aria-label="Month" value={month} onChange={(e) => go(e.target.value, months)} className={`${inputCls} mt-1 w-48!`}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </label>
      {counts && (
        <label className="flex flex-col text-[13px] text-mute">
          Compare
          <select aria-label="Months to compare" value={months} onChange={(e) => go(month, Number(e.target.value))} className={`${inputCls} mt-1 w-40!`}>
            {counts.map((n) => (
              <option key={n} value={n}>{n} months</option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}
