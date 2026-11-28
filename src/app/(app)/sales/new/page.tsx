import Link from "next/link";
import { PageHead, Empty } from "@/components/ui";
import { SaleForm } from "@/components/sale-form";
import { saleProductOpts, groupOpts, partyOpts } from "@/lib/options";
import { db } from "@/lib/db";
import { todayStr } from "@/lib/dates";

export default async function NewSale({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const wholesale = (await searchParams).type === "wholesale";
  const [products, groups, customers, accounts] = await Promise.all([
    saleProductOpts(),
    groupOpts(),
    partyOpts("CUSTOMER"),
    db.account.findMany({ where: { active: true }, select: { id: true, name: true, type: true }, orderBy: { id: "asc" } }),
  ]);
  if (!products.length) return <Empty>No items yet. <Link className="text-navy underline" href="/stock/products/new">Add your first item</Link> (or import them) before recording sales.</Empty>;
  return (
    <>
      <PageHead
        title={wholesale ? "New wholesale invoice" : "New retail sale"}
        sub={wholesale ? "Customer, items, and what was received. The rest goes on the customer's account." : "One customer's sale, or the whole day's retail sales item by item."}
        actions={<Link className="text-sm text-navy" href={`/sales/new?type=${wholesale ? "retail" : "wholesale"}`}>Switch to {wholesale ? "retail" : "wholesale"} →</Link>}
      />
      <SaleForm key={wholesale ? "w" : "r"} products={products} groups={groups} customers={customers} accounts={accounts} initial={{ channel: wholesale ? "WHOLESALE" : "RETAIL", date: todayStr(), partyId: null, note: "", discount: "", lines: [], payments: [] }} />
    </>
  );
}
