import "server-only";
// Sales returns and purchase returns: what is still left to return on a sale or purchase.
// (Saving a return is saveReturn in actions.ts.)
import { Prisma } from "@prisma/client";
import { db } from "./db";
import { D, type Decimal } from "./num";

type TxC = Prisma.TransactionClient;

/** What is left to return on each line of a sale or purchase, after its active returns. */
export async function returnableOf(tx: TxC | typeof db, id: number) {
  const v = await tx.voucher.findUnique({
    where: { id },
    include: {
      lines: { orderBy: { id: "asc" } },
      valueLines: { orderBy: { id: "asc" } },
      returns: { where: { status: "ACTIVE" }, include: { lines: true, valueLines: true } },
    },
  });
  if (!v) return null;
  // returned so far, per product (item lines) and per original value line
  const backQty = new Map<number, Decimal>();
  const backAmt = new Map<number, Decimal>();
  const backVal = new Map<number, Decimal>();
  for (const r of v.returns) {
    for (const l of r.lines) {
      backQty.set(l.productId, (backQty.get(l.productId) ?? D(0)).plus(D(l.qty).neg()));
      backAmt.set(l.productId, (backAmt.get(l.productId) ?? D(0)).plus(D(l.amount).neg()));
    }
    for (const l of r.valueLines) if (l.returnOfLineId) backVal.set(l.returnOfLineId, (backVal.get(l.returnOfLineId) ?? D(0)).plus(D(l.sales).neg()));
  }
  // one row per product: an invoice may list the same item twice
  const items = new Map<number, { productId: number; groupId: number | null; qty: Decimal; amount: Decimal; cost: Decimal | null; costPending: boolean }>();
  for (const l of v.lines) {
    const it = items.get(l.productId) ?? { productId: l.productId, groupId: l.groupId, qty: D(0), amount: D(0), cost: D(0), costPending: false };
    it.qty = it.qty.plus(D(l.qty));
    it.amount = it.amount.plus(D(l.amount));
    if (l.enteredCost == null) it.costPending = true;
    else it.cost = it.cost!.plus(D(l.enteredCost));
    items.set(l.productId, it);
  }
  return {
    voucher: v,
    items: [...items.values()].map((it) => {
      const leftQty = it.qty.minus(backQty.get(it.productId) ?? D(0));
      const leftAmt = it.amount.minus(backAmt.get(it.productId) ?? D(0));
      return { ...it, cost: it.costPending ? null : it.cost, leftQty: leftQty.lt(0) ? D(0) : leftQty, leftAmount: leftAmt.lt(0) ? D(0) : leftAmt };
    }),
    values: v.valueLines.map((l) => {
      const left = D(l.sales).minus(backVal.get(l.id) ?? D(0));
      return { line: l, left: left.lt(0) ? D(0) : left };
    }),
  };
}

