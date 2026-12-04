import { notFound, redirect } from "next/navigation";
import { dayEndKind } from "@/lib/day-end";
import { db } from "@/lib/db";
import { PageHead } from "@/components/ui";
import { SaleForm } from "@/components/sale-form";
import { ValueSaleForm } from "@/components/value-sale-form";
import { saleProductOpts, groupOpts, partyOpts, valueItemOpts, narrationOpts } from "@/lib/options";
import { fromDate } from "@/lib/dates";
import { D } from "@/lib/num";

export default async function EditSale({ params }: { params: Promise<{ id: string }> }) {
  const v = await db.voucher.findUnique({ where: { id: Number((await params).id) }, include: { lines: { orderBy: { id: "asc" } }, valueLines: { orderBy: { id: "asc" } }, payments: true } });
  if (!v || v.type !== "SALE") notFound();
  // a wholesale day-end total is edited on its own simple screen
  if (dayEndKind(v.note) === "WHOLESALE" && v.channel === "WHOLESALE" && v.valueLines.length === 1) redirect(`/sales/wholesale-day-end?id=${v.id}`);
  if (!v.lines.length) {
    const [groups, customers, accounts, items, narrations] = await Promise.all([
      groupOpts(),
      partyOpts("CUSTOMER", v.partyId),
      db.account.findMany({ where: { OR: [{ active: true }, { id: { in: v.payments.map((p) => p.accountId) } }] }, select: { id: true, name: true, type: true }, orderBy: { id: "asc" } }),
      valueItemOpts(),
      narrationOpts(),
    ]);
    const missing = v.valueLines.filter((l) => !groups.some((g) => g.id === l.groupId)).map((l) => l.groupId);
    const allGroups = missing.length ? [...groups, ...(await db.productGroup.findMany({ where: { id: { in: missing } }, select: { id: true, name: true } }))] : groups;
    return (
      <>
        <PageHead title={`Edit ${v.number}`} sub="Saving replaces this sale's figures, the customer's account and cash/bank. The change is kept in the history." />
        <ValueSaleForm
          groups={allGroups}
          items={items}
          narrations={narrations}
          customers={customers}
          accounts={accounts}
          initial={{
            id: v.id,
            channel: v.channel ?? "RETAIL",
            date: fromDate(v.date),
            partyId: v.partyId,
            note: v.note ?? "",
            lines: v.valueLines.map((l) => ({ groupId: l.groupId, item: l.item ?? "", qty: l.qty !== null ? D(l.qty).toString() : "", unit: l.unit ?? "", rate: l.rate !== null ? D(l.rate).toString() : "", narration: l.narration, sales: D(l.sales).toString(), cost: l.costEntered ? D(l.cost).toString() : null })),
            payments: v.payments.map((p) => ({ accountId: p.accountId, amount: D(p.amount).toString() })),
            credit: D(v.amount).minus(D(v.paidAmount)).toString(),
            freight: D(v.freight).isZero() ? "" : D(v.freight).toString(),
          }}
        />
      </>
    );
  }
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
          freight: D(v.freight).isZero() ? "" : D(v.freight).toString(),
          lines: v.lines.map((l) => {
            const rate = l.rate !== null ? D(l.rate) : null;
            const amount = rate && !disc.isZero() ? rate.times(D(l.qty)).toDecimalPlaces(2) : D(l.amount);
            return { productId: l.productId, qty: D(l.qty).toString(), rate: rate ? rate.toString() : "", amount: amount.toString(), cost: l.enteredCost !== null ? D(l.enteredCost).toString() : null };
          }),
          payments: v.payments.map((p) => ({ accountId: p.accountId, amount: D(p.amount).toString() })),
        }}
      />
    </>
  );
}
