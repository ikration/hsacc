import { AdjustFormPage } from "@/lib/adjust-page";
import { todayStr } from "@/lib/dates";
export default async function P({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const type = (await searchParams).type === "OPENING_STOCK" ? "OPENING_STOCK" : "ADJUSTMENT";
  return <AdjustFormPage title="Stock adjustment" initial={{ type, date: todayStr(), note: "", lines: [] }} />;
}
