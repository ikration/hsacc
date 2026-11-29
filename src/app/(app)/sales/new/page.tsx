import Link from "next/link";
import { PageHead, Empty } from "@/components/ui";
import { SaleForm } from "@/components/sale-form";
import { ValueSaleForm } from "@/components/value-sale-form";
import { saleProductOpts, groupOpts, partyOpts, valueItemOpts, narrationOpts } from "@/lib/options";
import { db } from "@/lib/db";
import { todayStr } from "@/lib/dates";

export default async function NewSale({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const wholesale = sp.type === "wholesale";
  const items = sp.mode === "items";
  const type = wholesale ? "wholesale" : "retail";
  const [groups, customers, accounts] = await Promise.all([
    groupOpts(),
    partyOpts("CUSTOMER"),
    db.account.findMany({ where: { active: true }, select: { id: true, name: true, type: true }, orderBy: { id: "asc" } }),
  ]);
  if (!groups.length) return <Empty>No inventory groups yet. <Link className="text-navy underline" href="/stock/groups">Add your groups</Link> (Bags, Khaad, Net…) before recording sales.</Empty>;
  const switcher = (
    <div className="flex flex-col items-end gap-1 text-sm">
      <Link className="text-navy" href={`/sales/new?type=${wholesale ? "retail" : "wholesale"}${items ? "&mode=items" : ""}`}>Switch to {wholesale ? "retail" : "wholesale"} →</Link>
      <Link className="text-mute underline-offset-2 hover:underline" href={`/sales/new?type=${type}${items ? "" : "&mode=items"}`}>{items ? "Back to entry by value" : "Item-wise entry (exact stock, optional)"}</Link>
    </div>
  );
  if (items) {
    const products = await saleProductOpts();
    if (!products.length) return <Empty>No items yet. <Link className="text-navy underline" href="/stock/products/new">Add your first item</Link>, or <Link className="text-navy underline" href={`/sales/new?type=${type}`}>enter the sale by value</Link>.</Empty>;
    return (
      <>
        <PageHead title={wholesale ? "Wholesale sale, item-wise" : "Retail sale, item-wise"} sub="Optional: use this only when you know the exact items and quantities. Stock quantities go down exactly." actions={switcher} />
        <SaleForm key={type} products={products} groups={groups} customers={customers} accounts={accounts} initial={{ channel: wholesale ? "WHOLESALE" : "RETAIL", date: todayStr(), partyId: null, note: "", discount: "", lines: [], payments: [] }} />
      </>
    );
  }
  const [itemList, narrations] = await Promise.all([valueItemOpts(), narrationOpts()]);
  return (
    <>
      <PageHead
        title={wholesale ? "Wholesale sale" : "Retail sales"}
        sub={wholesale ? "One customer: the goods by group (item, qty and price if you want), the margin, and what was received." : "The day's counter sales by group (item, qty and price if you want), the margin, and how it was paid."}
        actions={switcher}
      />
      <ValueSaleForm key={type} groups={groups} items={itemList} narrations={narrations} customers={customers} accounts={accounts} initial={{ channel: wholesale ? "WHOLESALE" : "RETAIL", date: todayStr(), partyId: null, note: "", lines: [], payments: [], credit: "" }} />
    </>
  );
}
