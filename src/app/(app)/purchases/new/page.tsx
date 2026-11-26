import { PageHead } from "@/components/ui";
import { PurchaseForm } from "@/components/purchase-form";
import { productOpts, partyOpts, accountOpts } from "@/lib/options";
import { todayStr } from "@/lib/dates";
import { Empty } from "@/components/ui";
import Link from "next/link";

export default async function NewPurchase() {
  const [products, suppliers, accounts] = await Promise.all([productOpts(), partyOpts("SUPPLIER"), accountOpts()]);
  if (!products.length) return <Empty>Add your products first in <Link className="text-navy underline" href="/stock/products/new">Stock → New product</Link>.</Empty>;
  return (
    <>
      <PageHead title="New purchase" sub="Several bills of the same product can be one entry: total qty and total amount." />
      <PurchaseForm products={products} suppliers={suppliers} accounts={accounts} initial={{ date: todayStr(), partyId: null, billNo: "", note: "", paidAmount: "", accountId: null, lines: [] }} />
    </>
  );
}
