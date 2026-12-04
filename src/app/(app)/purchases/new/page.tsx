import { PageHead } from "@/components/ui";
import { PurchaseForm } from "@/components/purchase-form";
import { productOpts, partyOpts, accountOpts } from "@/lib/options";
import { todayStr } from "@/lib/dates";
import { Empty } from "@/components/ui";
import Link from "next/link";

export default async function NewPurchase({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const partyId = Number((await searchParams).party) || null;
  const [products, suppliers, accounts] = await Promise.all([productOpts(), partyOpts("SUPPLIER", partyId), accountOpts()]);
  if (!products.length) return <Empty>Add your products first in <Link className="text-navy underline" href="/stock/products/new">Stock → New product</Link>.</Empty>;
  return (
    <>
      <PageHead title="New purchase" />
      <PurchaseForm products={products} suppliers={suppliers} accounts={accounts} initial={{ date: todayStr(), partyId, billNo: "", note: "", paidAmount: "", accountId: null, freight: "", lines: [] }} />
    </>
  );
}
