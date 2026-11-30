// Copy of src/lib/period.ts (keep the two the same).
// Statement periods: This month (the default), Last month, This year, All time, or Custom dates.
// Pure date-string maths (YYYY-MM-DD) so the portal and the Android app (mobile/src/period.ts, a copy)
// work out exactly the same From and To dates.

export type PeriodPreset = "month" | "lastmonth" | "year" | "all" | "custom";
export const PERIOD_LABELS: Record<PeriodPreset, string> = { month: "This month", lastmonth: "Last month", year: "This year", all: "All time", custom: "Custom period" };
export const PERIODS = Object.keys(PERIOD_LABELS) as PeriodPreset[];

const pad = (n: number) => String(n).padStart(2, "0");
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-12

/** From / To for a preset, given today's date. All time: no dates. Custom: whatever was typed. */
export function periodRange(preset: PeriodPreset, today: string, custom: { from?: string; to?: string } = {}): { from?: string; to?: string } {
  const [y, m] = today.split("-").map(Number);
  if (preset === "month") return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(lastDay(y, m))}` };
  if (preset === "lastmonth") {
    const ly = m === 1 ? y - 1 : y, lm = m === 1 ? 12 : m - 1;
    return { from: `${ly}-${pad(lm)}-01`, to: `${ly}-${pad(lm)}-${pad(lastDay(ly, lm))}` };
  }
  if (preset === "year") return { from: `${y}-01-01`, to: `${y}-12-31` };
  if (preset === "all") return {};
  let { from, to } = custom;
  if (from && to && from > to) [from, to] = [to, from];
  return { from: from || undefined, to: to || undefined };
}

/** Which preset a pair of dates matches (so a link with dates shows the right chip). */
export function presetOf(today: string, from?: string, to?: string): PeriodPreset {
  if (!from && !to) return "all";
  for (const p of ["month", "lastmonth", "year"] as const) {
    const r = periodRange(p, today);
    if (r.from === from && r.to === to) return p;
  }
  return "custom";
}

/** "01-11-2026 to 30-11-2026" / "All dates". */
export function periodText(from?: string, to?: string) {
  const d = (s: string) => s.split("-").reverse().join("-");
  if (!from && !to) return "All dates";
  return `${from ? d(from) : "Beginning"} to ${to ? d(to) : "today"}`;
}
