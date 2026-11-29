import { notFound } from "next/navigation";
import Link from "next/link";
import { db } from "@/lib/db";
import { ensureStock } from "@/lib/stock";
import { PageHead, Table, th, thR, Stat, Empty, Tag, Notice } from "@/components/ui";
import { ProductForm } from "@/components/product-form";
import { History } from "@/components/history";
import { ExportPdfButton } from "@/components/export-pdf-button";
import { fmtMoney, fmtQty, D, ZERO } from "@/lib/num";
import { fmtDate, fromDate } from "@/lib/dates";

const PAGE = 60;

export default async function ProductPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const id = Number((await params).id);
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page) || 1);
  await ensureStock();
  const [p, groups, days, count, opening, changes] = await Promise.all([
    db.product.findUnique({ where: { id }, include: { group: true } }),
    db.productGroup.findMany({ select: { id: true, name: true, active: true }, orderBy: { name: "asc" } }),
    db.stockDay.findMany({ where: { productId: id }, orderBy: { date: "desc" }, skip: (page - 1) * PAGE, take: PAGE }),
    db.stockDay.count({ where: { productId: id } }),
    db.voucherLine.aggregate({ where: { productId: id, voucher: { type: "OPENING_STOCK", status: "ACTIVE" } }, _sum: { qty: true, amount: true } }),
    db.productGroupChange.findMany({ where: { productId: id }, orderBy: { at: "desc" }, take: 10 }),
  ]);
  if (!p) notFound();
  const latest = page === 1 ? days[0] : await db.stockDay.findFirst({ where: { productId: id }, orderBy: { date: "desc" } });
  const qty = latest ? D(latest.closingQty) : ZERO;
  const value = latest ? D(latest.closingValue) : ZERO;
  const gName = new Map(groups.map((g) => [g.id, g.name]));
  const allGroups = groups.filter((g) => g.active || g.id === p.groupId);
  return (
    <>
      <PageHead
        title={p.name}
        actions={<ExportPdfButton href={`/api/pdf?doc=product&id=${p.id}`} label="Stock movement PDF" />}
        sub={<>{p.group ? <Link className="text-navy" href={`/stock?group=${p.group.id}`}>{p.group.name}</Link> : <span className="text-bad">No group</span>}{p.code && <> · {p.code}</>} · unit {p.unit} {!p.active && <Tag tone="mute">Inactive</Tag>}</>}
      />
      {!p.groupId && <Notice tone="bad">This item has no group, so it can&apos;t be bought or sold until you choose one below.</Notice>}
      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
        <Stat label="Opening qty" value={`${fmtQty(D(opening._sum.qty ?? 0))} ${p.unit}`} />
        <Stat label="Opening value" value={fmtMoney(D(opening._sum.amount ?? 0))} />
        <Stat label="In stock now" value={`${fmtQty(qty)} ${p.unit}`} tone={qty.isNegative() ? "bad" : "tint"} />
        <Stat label="Stock value" value={fmtMoney(value)} tone="tint" />
        <Stat label="Avg cost" value={qty.gt(0) ? fmtMoney(value.div(qty)) : latest ? fmtMoney(D(latest.avgCost)) : "–"} />
      </div>
      <h2 className="mb-2 font-semibold">Day-by-day movement</h2>
      {days.length === 0 ? <Empty>No movement yet.</Empty> : (
        <Table head={<tr><th className={th}>Date</th><th className={thR}>Opening</th><th className={thR}>Purchased</th><th className={thR}>Purchase amt</th><th className={thR}>Avg cost</th><th className={thR}>Adjusted</th><th className={thR}>Sold</th><th className={thR}>Sales</th><th className={thR}>Profit</th><th className={thR}>Closing</th><th className={thR}>Closing value</th></tr>}>
          {days.map((d) => {
            const ds = fromDate(d.date);
            const sales = D(d.sales), profit = sales.minus(D(d.costOfSales));
            const n = (v: unknown) => D(v as string);
            return (
              <tr key={ds}>
                <td className="num"><Link className="text-navy" href={`/closing/${ds}`}>{fmtDate(ds)}</Link></td>
                <td className="num text-right">{fmtQty(n(d.openingQty))}</td>
                <td className="num text-right">{n(d.inQty).isZero() ? "" : fmtQty(n(d.inQty))}</td>
                <td className="num text-right">{n(d.inValue).isZero() ? "" : fmtMoney(n(d.inValue))}</td>
                <td className="num text-right">{n(d.avgCost).toFixed(2)}</td>
                <td className="num text-right">{n(d.adjQty).isZero() ? "" : fmtQty(n(d.adjQty))}</td>
                <td className="num text-right">{n(d.soldQty).isZero() ? "" : fmtQty(n(d.soldQty))}</td>
                <td className="num text-right">{sales.isZero() ? "" : fmtMoney(sales)}</td>
                <td className="num text-right">{sales.isZero() ? "" : fmtMoney(profit)}</td>
                <td className={`num text-right ${n(d.closingQty).isNegative() ? "font-semibold text-bad" : ""}`}>{fmtQty(n(d.closingQty))}</td>
                <td className="num text-right">{fmtMoney(n(d.closingValue))}</td>
              </tr>
            );
          })}
        </Table>
      )}
      {count > PAGE && (
        <div className="mt-2 flex gap-3 text-sm">
          {page > 1 && <Link className="text-navy" href={`?page=${page - 1}`}>← Newer</Link>}
          <span className="text-mute">Page {page} of {Math.ceil(count / PAGE)}</span>
          {page * PAGE < count && <Link className="text-navy" href={`?page=${page + 1}`}>Older →</Link>}
        </div>
      )}
      {changes.length > 0 && (
        <p className="mt-3 text-sm text-mute">
          Group changes: {changes.map((c) => `${fmtDate(fromDate(c.effectiveDate))} ${c.fromGroupId ? gName.get(c.fromGroupId) ?? "old group" : "none"} → ${c.toGroupId ? gName.get(c.toGroupId) ?? "?" : "none"}`).join(" · ")}
        </p>
      )}
      <h2 className="mb-2 mt-6 font-semibold">Edit item</h2>
      <ProductForm groups={allGroups} p={{ id: p.id, name: p.name, code: p.code ?? "", groupId: p.groupId, unit: p.unit, lowStockQty: D(p.lowStockQty).toString(), purchasePrice: p.purchasePrice?.toString() ?? "", salePrice: p.salePrice?.toString() ?? "", active: p.active }} />
      <History entity="product" entityId={p.id} />
    </>
  );
}
