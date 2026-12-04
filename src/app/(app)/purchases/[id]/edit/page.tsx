import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { PageHead } from "@/components/ui";
import { PurchaseForm } from "@/components/purchase-form";
import { productOpts, partyOpts, accountOpts } from "@/lib/options";
import { fromDate } from "@/lib/dates";
import { D } from "@/lib/num";

export default async function EditPurchase({ params }: { params: Promise<{ id: string }> }) {
  const v = await db.voucher.findUnique({ where: { id: Number((await params).id) }, include: { lines: true } });
  if (!v || v.type !== "PURCHASE") notFound();
  const [products, suppliers, accounts] = await Promise.all([productOpts(v.lines.map((l) => l.productId)), partyOpts("SUPPLIER", v.partyId), accountOpts()]);
  return (
    <>
      <PageHead title={`Edit ${v.number}`} />
      <PurchaseForm
        products={products}
        suppliers={suppliers}
        accounts={accounts}
        initial={{
          id: v.id,
          date: fromDate(v.date),
          partyId: v.partyId,
          billNo: v.billNo ?? "",
          note: v.note ?? "",
          paidAmount: D(v.paidAmount).toString(),
          accountId: v.accountId,
          freight: D(v.freight).isZero() ? "" : D(v.freight).toString(),
          lines: v.lines.map((l) => ({ productId: l.productId, qty: D(l.qty).toString(), amount: D(l.amount).toString() })),
        }}
      />
    </>
  );
}
