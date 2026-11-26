import { notFound } from "next/navigation";
import Link from "next/link";
import { db } from "@/lib/db";
import { stockDays } from "@/lib/ledger";
import { PageHead, Table, th, thR, Card, Empty } from "@/components/ui";
import { ProductForm } from "@/components/product-form";
import { History } from "@/components/history";
import { fmtMoney, fmtQty, D } from "@/lib/num";
import { fmtDate } from "@/lib/dates";

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  const p = await db.product.findUnique({ where: { id }, include: { group: true } });
  if (!p) notFound();
  const [days, groups] = await Promise.all([stockDays(db, [id]), db.productGroup.findMany()]);
  const rows = [...(days.get(id) ?? [])].reverse();
  const last = rows[0];
  return (
    <>
      <PageHead title={p.name} sub={`${p.group?.name ?? "No group"} · unit ${p.unit}`} />
      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Card><div className="text-[13px] text-mute">In stock</div><div className="num text-xl font-semibold">{last ? fmtQty(last.closingQty) : 0} {p.unit}</div></Card>
        <Card><div className="text-[13px] text-mute">Value</div><div className="num text-xl font-semibold">{fmtMoney(last?.closingValue ?? 0)}</div></Card>
        <Card><div className="text-[13px] text-mute">Avg cost</div><div className="num text-xl font-semibold">{last && !last.closingQty.isZero() ? fmtMoney(last.closingValue.div(last.closingQty)) : last ? fmtMoney(last.avgCost) : "–"}</div></Card>
      </div>
      <h2 className="mb-2 font-semibold">Day-by-day movement</h2>
      {rows.length === 0 ? <Empty>No movement yet.</Empty> : (
        <Table head={<tr><th className={th}>Date</th><th className={thR}>Opening</th><th className={thR}>Purchased</th><th className={thR}>Purchase amt</th><th className={thR}>Avg cost</th><th className={thR}>Adjusted</th><th className={thR}>Sold</th><th className={thR}>Sales</th><th className={thR}>Profit</th><th className={thR}>Closing</th><th className={thR}>Closing value</th></tr>}>
          {rows.map((d) => (
            <tr key={d.date}>
              <td className="num"><Link className="text-navy" href={`/closing/${d.date}`}>{fmtDate(d.date)}</Link></td>
              <td className="num text-right">{fmtQty(d.openingQty)}</td>
              <td className="num text-right">{d.inQty.isZero() ? "" : fmtQty(d.inQty)}</td>
              <td className="num text-right">{d.inValue.isZero() ? "" : fmtMoney(d.inValue)}</td>
              <td className="num text-right">{d.avgCost.toFixed(4)}</td>
              <td className="num text-right">{d.adjQty.isZero() ? "" : fmtQty(d.adjQty)}</td>
              <td className="num text-right">{d.soldQty.isZero() ? "" : fmtQty(d.soldQty)}</td>
              <td className="num text-right">{d.sales.isZero() ? "" : fmtMoney(d.sales)}</td>
              <td className="num text-right">{d.sales.isZero() ? "" : fmtMoney(d.profit)}</td>
              <td className={`num text-right ${d.closingQty.isNegative() ? "text-bad font-semibold" : ""}`}>{fmtQty(d.closingQty)}</td>
              <td className="num text-right">{fmtMoney(d.closingValue)}</td>
            </tr>
          ))}
        </Table>
      )}
      <h2 className="mb-2 mt-6 font-semibold">Edit product</h2>
      <ProductForm groups={groups.map((g) => g.name)} p={{ id: p.id, name: p.name, group: p.group?.name ?? "", unit: p.unit, lowStockQty: D(p.lowStockQty).toString(), active: p.active }} />
      <History entity="product" entityId={p.id} />
    </>
  );
}
