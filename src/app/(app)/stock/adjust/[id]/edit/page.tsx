import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { AdjustFormPage } from "@/lib/adjust-page";
import { fromDate } from "@/lib/dates";
import { D } from "@/lib/num";
export default async function P({ params }: { params: Promise<{ id: string }> }) {
  const v = await db.voucher.findUnique({ where: { id: Number((await params).id) }, include: { lines: true } });
  if (!v || !["ADJUSTMENT", "OPENING_STOCK"].includes(v.type)) notFound();
  return (
    <AdjustFormPage
      title={`Edit ${v.number}`}
      initial={{ id: v.id, type: v.type as "ADJUSTMENT", date: fromDate(v.date), note: v.note ?? "", lines: v.lines.map((l) => ({ productId: l.productId, qty: D(l.qty).toString(), amount: D(l.amount).toString(), reason: l.reason ?? "" })) }}
    />
  );
}
