import { notFound } from "next/navigation";
import Link from "next/link";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { PageHead, Card, Table, th, thR, Tag, LinkButton, Notice } from "@/components/ui";
import { CancelForm } from "@/components/cancel-form";
import { PrintLetterhead, PrintFooterNote } from "@/components/print-letterhead";
import { ExportPdfButton } from "@/components/export-pdf-button";
import { History } from "@/components/history";
import { fmtMoney, fmtQty, fmtPct, D, ZERO } from "@/lib/num";
import { marginPct } from "@/lib/costing";
import { fmtDateLong, fromDate } from "@/lib/dates";
import { pdfDate } from "@/lib/pdf/template";

export default async function SaleDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const [v, user] = await Promise.all([
    db.voucher.findUnique({
      where: { id: Number((await params).id) },
      include: { party: { select: { id: true, name: true, phone: true, town: true } }, payments: { include: { account: { select: { name: true } } } }, valueLines: { orderBy: { id: "asc" }, include: { group: { select: { name: true } }, ledger: { select: { name: true } } } }, lines: { orderBy: { id: "asc" }, include: { product: { select: { name: true, unit: true, group: { select: { name: true } } } } } } },
    }),
    getUser(),
  ]);
  if (!v || v.type !== "SALE") notFound();
  const credit = D(v.amount).minus(D(v.paidAmount));
  const byValue = v.valueLines.length > 0;
  const lineNarr = v.valueLines.some((l) => l.narration.trim() !== "");
  const vCost = v.valueLines.reduce((a, l) => a.plus(D(l.cost)), ZERO);
  const costKnown = v.lines.every((l) => l.cost !== null);
  const cost = v.lines.reduce((a, l) => a.plus(D(l.cost ?? 0)), ZERO);
  const gross = v.lines.reduce((a, l) => a.plus(l.rate !== null ? D(l.rate).times(D(l.qty)).toDecimalPlaces(2) : D(l.amount)), ZERO);
  const wholesale = v.channel === "WHOLESALE";
  return (
    <>
      {(await searchParams).saved && <div className="no-print"><Notice>Saved {v.number}. Stock{v.partyId ? ", the customer's account" : ""} and cash/bank are updated.</Notice></div>}
      <div className="no-print">
      <PageHead
        title={`${wholesale ? "Wholesale invoice" : "Retail sale"} ${v.number}`}
        sub={fmtDateLong(fromDate(v.date))}
        actions={
          <>
            {v.status === "ACTIVE" && <LinkButton href={`/sales/new?type=${wholesale ? "wholesale" : "retail"}`} kind="brand">+ Another</LinkButton>}
            <ExportPdfButton href={`/api/pdf?doc=voucher&id=${v.id}`} label="Export invoice PDF" />
            <a href={`/api/pdf?doc=voucher&id=${v.id}&inline=1`} target="_blank" rel="noopener" className="no-print inline-flex min-h-10 items-center justify-center gap-1 rounded-lg border border-line bg-white px-3.5 text-sm font-semibold text-ink hover:bg-tint">Print invoice</a>
            {v.status === "ACTIVE" && <LinkButton href={`/sales/${v.id}/edit`}>Edit</LinkButton>}
            {v.status === "ACTIVE" && user?.role === "OWNER" && <CancelForm id={v.id} />}
          </>
        }
      />
      </div>
      {v.status === "CANCELLED" && <Notice tone="bad">Cancelled: {v.cancelReason}. Stock, the customer&apos;s account and cash/bank no longer include it.</Notice>}
      <PrintLetterhead title={v.status === "CANCELLED" ? "Sales invoice (cancelled)" : "Sales invoice"} number={v.number} date={pdfDate(fromDate(v.date))} to={v.party ? [v.party.name, v.party.town ?? "", v.party.phone ?? ""] : ["Walk-in customer"]} />
      <div className="no-print mb-4 grid gap-3 sm:grid-cols-4">
        <Card><div className="text-[13px] text-mute">Customer</div><div className="font-semibold">{v.party ? <Link className="text-navy" href={`/parties/${v.party.id}`}>{v.party.name}</Link> : "Walk-in"}</div></Card>
        <Card><div className="text-[13px] text-mute">Total</div><div className="num font-semibold">{fmtMoney(v.amount)}</div></Card>
        <Card><div className="text-[13px] text-mute">Received</div><div className="num font-semibold">{v.payments.length ? v.payments.map((p) => `${p.account.name} ${fmtMoney(p.amount)}`).join(" · ") : "–"}</div></Card>
        <Card><div className="text-[13px] text-mute">Credit</div><div className="num font-semibold">{credit.gt(0) ? <Tag tone="brand">{fmtMoney(credit)}</Tag> : <Tag>Paid</Tag>}</div></Card>
      </div>
      {byValue && v.note && <div className="mb-3 rounded-xl border border-line bg-white p-3 text-sm"><div className="text-[13px] text-mute">Narration</div><p className="whitespace-pre-line">{v.note}</p></div>}
      {byValue ? (
        <Table
          head={<tr><th className={`${th} no-print`}>Group</th><th className={th}>Item</th><th className={thR}>Qty</th><th className={thR}>Price</th>{lineNarr && <th className={th}>Narration</th>}<th className={thR}>Total</th><th className={`${thR} no-print`}>Cost</th><th className={`${thR} no-print`}>Profit</th><th className={`${thR} no-print`}>Margin</th></tr>}
          foot={<tr><td className="no-print" /><td colSpan={lineNarr ? 4 : 3}>Total</td><td className="num text-right">{fmtMoney(v.amount)}</td><td className="num no-print text-right">{fmtMoney(vCost)}</td><td className="num no-print text-right">{fmtMoney(D(v.amount).minus(vCost))}</td><td className="num no-print text-right">{fmtPct(marginPct(D(v.amount).minus(vCost), D(v.amount)))}</td></tr>}
        >
          {v.valueLines.map((l) => (
            <tr key={l.id}>
              <td className="no-print">{l.group.name}</td>
              <td>{l.item ?? (lineNarr ? "" : <span className="print-only">{l.group.name}</span>)}</td>
              <td className="num text-right">{l.qty !== null ? `${fmtQty(l.qty)} ${l.unit ?? ""}` : ""}</td>
              <td className="num text-right">{l.rate !== null ? fmtMoney(l.rate) : ""}</td>
              {lineNarr && <td>{l.narration}</td>}
              <td className="num text-right">{fmtMoney(l.sales)}</td>
              <td className="num no-print text-right">{fmtMoney(l.cost)}</td>
              <td className="num no-print text-right">{fmtMoney(D(l.sales).minus(D(l.cost)))}</td>
              <td className="num no-print text-right">{fmtPct(marginPct(D(l.sales).minus(D(l.cost)), D(l.sales)))}</td>
            </tr>
          ))}
        </Table>
      ) : (
      <Table
        head={<tr><th className={th}>Item</th><th className={`${th} no-print`}>Group</th><th className={thR}>Qty</th><th className={thR}>Price</th><th className={thR}>Amount</th><th className={`${thR} no-print`}>Profit</th></tr>}
        foot={
          <>
            {!D(v.discount).isZero() && <tr><td colSpan={3}>Discount</td><td className="no-print" /><td className="num text-right">−{fmtMoney(v.discount)}</td><td className="no-print" /></tr>}
            <tr><td colSpan={3}>Total</td><td className="no-print" /><td className="num text-right">{fmtMoney(v.amount)}</td><td className="num no-print text-right">{costKnown ? fmtMoney(D(v.amount).minus(cost)) : ""}</td></tr>
          </>
        }
      >
        {v.lines.map((l) => {
          const lineGross = l.rate !== null ? D(l.rate).times(D(l.qty)).toDecimalPlaces(2) : D(l.amount);
          return (
            <tr key={l.id}>
              <td><Link className="text-navy" href={`/stock/products/${l.productId}`}>{l.product.name}</Link></td>
              <td className="no-print">{l.product.group?.name ?? ""}</td>
              <td className="num text-right">{fmtQty(l.qty)} {l.product.unit}</td>
              <td className="num text-right">{l.rate !== null ? fmtMoney(l.rate) : fmtMoney(D(l.amount).div(D(l.qty)))}</td>
              <td className="num text-right">{fmtMoney(lineGross)}</td>
              <td className="num no-print text-right">{l.cost !== null ? fmtMoney(D(l.amount).minus(D(l.cost))) : ""}</td>
            </tr>
          );
        })}
      </Table>
      )}
      {!byValue && !gross.eq(D(v.amount).plus(D(v.discount))) && <p className="no-print mt-1 text-xs text-mute">Line amounts are before the discount; profit is after it.</p>}
      <div className="print-only mt-3">Received: {v.payments.length ? v.payments.map((p) => `${p.account.name} ${fmtMoney(p.amount)}`).join(", ") : "nil"}{credit.gt(0) ? ` · Balance due ${fmtMoney(credit)}` : ""}</div>
      {!byValue && v.note && <p className="mt-3 text-sm text-mute">{v.note}</p>}
      <PrintFooterNote />
      <div className="no-print"><History entity="voucher" entityId={v.id} /></div>
    </>
  );
}
