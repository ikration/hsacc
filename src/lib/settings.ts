import { cache } from "react";
import { db } from "./db";

export const DEFAULTS = {
  shopName: "Husaini Shop",
  currency: "INR",
  defaultInputMode: "SALES",
  staffEditDays: "7",
};
export type SettingKey = keyof typeof DEFAULTS;

export const getSettings = cache(async (): Promise<Record<SettingKey, string>> => {
  const rows = await db.setting.findMany();
  const out = { ...DEFAULTS };
  for (const r of rows) if (r.key in out) out[r.key as SettingKey] = r.value;
  return out;
});
