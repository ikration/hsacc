import { notFound } from "next/navigation";
import Link from "next/link";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { PageHead, Table, th, thR, LinkButton, Notice } from "@/components/ui";
import { CancelForm } from "@/components/cancel-form";
import { History } from "@/components/history";
import { ExportPdfButton } from "@/components/export-pdf-button";
import { fmtMoney, fmtQty } from "@/lib/num";
import { fmtDateLong, fromDate } from "@/lib/dates";

export default async function P({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const v = await db.voucher.findUnique({ where: { id: Number((await params).id) }, include: { lines: { include: { product: true } } } });
  if (!v || !["ADJUSTMENT", "OPENING_STOCK"].includes(v.type)) notFound();
  const user = await getUser();
  const opening = v.type === "OPENING_STOCK";
  return (
    <>
      {(await searchParams).saved && <Notice>Saved {v.number}. Stock is updated.</Notice>}
      <PageHead title={`${opening ? "Opening stock" : "Stock adjustment"} ${v.number}`} sub={fmtDateLong(fromDate(v.date))}
        actions={<><ExportPdfButton href={`/api/pdf?doc=voucher&id=${v.id}`} />{v.status === "ACTIVE" && <><LinkButton href={`/stock/adjust/${v.id}/edit`}>Edit</LinkButton>{user?.role === "OWNER" && <CancelForm id={v.id} />}</>}</>} />
      {v.status === "CANCELLED" && <Notice tone="bad">Cancelled: {v.cancelReason}</Notice>}
      <Table head={<tr><th className={th}>Product</th><th className={thR}>Qty</th>{opening ? <th className={thR}>Value</th> : <th className={th}>Reason</th>}</tr>}>
        {v.lines.map((l) => (
          <tr key={l.id}>
            <td><Link className="text-navy" href={`/stock/products/${l.productId}`}>{l.product.name}</Link></td>
            <td className="num text-right">{fmtQty(l.qty)} {l.product.unit}</td>
            {opening ? <td className="num text-right">{fmtMoney(l.amount)}</td> : <td>{l.reason}</td>}
          </tr>
        ))}
      </Table>
      {v.note && <p className="mt-3 text-sm text-mute">{v.note}</p>}
      <History entity="voucher" entityId={v.id} />
    </>
  );
}
