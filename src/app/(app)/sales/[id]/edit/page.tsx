import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { PageHead } from "@/components/ui";
import { SaleForm } from "@/components/sale-form";
import { saleProductOpts, groupOpts, partyOpts } from "@/lib/options";
import { fromDate } from "@/lib/dates";
import { D } from "@/lib/num";

export default async function EditSale({ params }: { params: Promise<{ id: string }> }) {
  const v = await db.voucher.findUnique({ where: { id: Number((await params).id) }, include: { lines: { orderBy: { id: "asc" } }, payments: true } });
  if (!v || v.type !== "SALE") notFound();
  const [products, groups, customers, accounts] = await Promise.all([
    saleProductOpts(v.lines.map((l) => l.productId)),
    groupOpts(),
    partyOpts("CUSTOMER", v.partyId),
    db.account.findMany({ where: { OR: [{ active: true }, { id: { in: v.payments.map((p) => p.accountId) } }] }, select: { id: true, name: true, type: true }, orderBy: { id: "asc" } }),
  ]);
  // lines were saved after the discount; show the price typed and the amount before discount
  const disc = D(v.discount);
  return (
    <>
      <PageHead title={`Edit ${v.number}`} sub="Saving updates stock, the customer's account and cash/bank. The change is kept in the history." />
      <SaleForm
        products={products}
        groups={groups}
        customers={customers}
        accounts={accounts}
        initial={{
          id: v.id,
          channel: v.channel ?? "RETAIL",
          date: fromDate(v.date),
          partyId: v.partyId,
          note: v.note ?? "",
          discount: disc.isZero() ? "" : disc.toString(),
          lines: v.lines.map((l) => {
            const rate = l.rate !== null ? D(l.rate) : null;
            const amount = rate && !disc.isZero() ? rate.times(D(l.qty)).toDecimalPlaces(2) : D(l.amount);
            return { productId: l.productId, qty: D(l.qty).toString(), rate: rate ? rate.toString() : "", amount: amount.toString() };
          }),
          payments: v.payments.map((p) => ({ accountId: p.accountId, amount: D(p.amount).toString() })),
        }}
      />
    </>
  );
}
