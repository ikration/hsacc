import { cache } from "react";
import { db } from "./db";

export const DEFAULTS = {
  shopName: "Husaini Shop",
  currency: "INR",
  defaultInputMode: "SALES",
  staffEditDays: "7",
  // payment record of credit parties: a bill paid within these days is fast / on time
  payFastDays: "7",
  payOnTimeDays: "30",
};
export type SettingKey = keyof typeof DEFAULTS;

export const getSettings = cache(async (): Promise<Record<SettingKey, string>> => {
  // the shop logo (a large data URL) is only read when a PDF or the Settings page needs it
  const rows = await db.setting.findMany({ where: { key: { in: Object.keys(DEFAULTS) } } });
  const out = { ...DEFAULTS };
  for (const r of rows) if (r.key in out) out[r.key as SettingKey] = r.value;
  return out;
});
