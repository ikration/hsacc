import { notFound } from "next/navigation";
import Link from "next/link";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { PageHead, Card, Table, th, thR, Tag, LinkButton, Notice } from "@/components/ui";
import { CancelForm } from "@/components/cancel-form";
import { History } from "@/components/history";
import { ExportPdfButton } from "@/components/export-pdf-button";
import { fmtMoney, fmtQty, D } from "@/lib/num";
import { fmtDateLong, fromDate } from "@/lib/dates";

export default async function PurchaseDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const v = await db.voucher.findUnique({ where: { id: Number((await params).id) }, include: { party: true, account: true, lines: { include: { product: true } }, returnOf: { select: { id: true, number: true } }, returns: { orderBy: { id: "asc" }, select: { id: true, number: true, amount: true, status: true } } } });
  if (!v || v.type !== "PURCHASE") notFound();
  const user = await getUser();
  const due = D(v.amount).minus(D(v.paidAmount));
  return (
    <>
      {(await searchParams).saved && <Notice>Saved {v.number}. Stock{v.partyId ? ", supplier balance" : ""} and cash are updated.</Notice>}
      <PageHead
        title={`${v.isReturn ? "Purchase return" : "Purchase"} ${v.number}`}
        sub={fmtDateLong(fromDate(v.date))}
        actions={(<><ExportPdfButton href={`/api/pdf?doc=voucher&id=${v.id}`} label="Export invoice PDF" />{v.status === "ACTIVE" && <>{!v.isReturn && <><LinkButton href="/purchases/new" kind="brand">+ Another</LinkButton><LinkButton href={`/purchases/${v.id}/edit`}>Edit</LinkButton></>}{user?.role === "OWNER" && <CancelForm id={v.id} />}</>}</>)}
      />
      {v.status === "CANCELLED" && <Notice tone="bad">Cancelled: {v.cancelReason}</Notice>}
      {v.isReturn && <Notice tone="info">Goods returned to the supplier{v.returnOf ? <> from <Link className="font-semibold text-navy" href={`/purchases/${v.returnOf.id}`}>{v.returnOf.number}</Link></> : ""}. Amounts are minus: they went out of stock and off the Payable (Out); a refund is a minus amount paid. To change it, cancel it and enter the return again in the app.</Notice>}
      {v.returns.length > 0 && <Notice tone="info">Returns from this purchase: {v.returns.map((r, i) => <span key={r.id}>{i ? ", " : ""}<Link className={`font-semibold text-navy ${r.status !== "ACTIVE" ? "line-through" : ""}`} href={`/purchases/${r.id}`}>{r.number}</Link> ({fmtMoney(r.amount)})</span>)}.</Notice>}
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Card><div className="text-[13px] text-mute">Supplier</div><div className="font-semibold">{v.party ? <Link className="text-navy" href={`/parties/${v.party.id}`}>{v.party.name}</Link> : "–"}</div></Card>
        <Card><div className="text-[13px] text-mute">Total</div><div className="num font-semibold">{fmtMoney(v.amount)}</div></Card>
        <Card><div className="text-[13px] text-mute">Paid now</div><div className="num font-semibold">{fmtMoney(v.paidAmount)} {v.account && <span className="text-mute font-normal">from {v.account.name}</span>}</div></Card>
        <Card><div className="text-[13px] text-mute">On account</div><div className="num font-semibold">{due.gt(0) ? <Tag tone="brand">{fmtMoney(due)}</Tag> : <Tag>Paid</Tag>}</div></Card>
      </div>
      <Table head={<tr><th className={th}>Product</th><th className={thR}>Qty</th><th className={thR}>Amount</th><th className={thR}>Avg rate</th></tr>}
        foot={<>{!D(v.freight).isZero() && <tr><td>Freight / transport</td><td /><td className="num text-right">{fmtMoney(v.freight)}</td><td /></tr>}<tr><td>Total</td><td /><td className="num text-right">{fmtMoney(v.amount)}</td><td /></tr></>}>
        {v.lines.map((l) => (
          <tr key={l.id}>
            <td><Link className="text-navy" href={`/stock/products/${l.productId}`}>{l.product.name}</Link></td>
            <td className="num text-right">{fmtQty(l.qty)} {l.product.unit}</td>
            <td className="num text-right">{fmtMoney(l.amount)}</td>
            <td className="num text-right">{D(l.qty).isZero() ? "–" : fmtMoney(D(l.amount).div(D(l.qty)))}</td>
          </tr>
        ))}
      </Table>
      {(v.billNo || v.note) && <p className="mt-3 text-sm text-mute">{v.billNo && <>Bill no. {v.billNo}. </>}{v.note}</p>}
      <History entity="voucher" entityId={v.id} />
    </>
  );
}
