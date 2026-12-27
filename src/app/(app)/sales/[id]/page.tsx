import { notFound } from "next/navigation";
import Link from "next/link";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { PageHead, Card, Table, th, thR, Tag, LinkButton, Notice } from "@/components/ui";
import { CancelForm } from "@/components/cancel-form";
import { MarkReceived } from "@/components/close-invoices";
import { PrintLetterhead, PrintFooterNote } from "@/components/print-letterhead";
import { ExportPdfButton } from "@/components/export-pdf-button";
import { History } from "@/components/history";
import { fmtMoney, fmtQty, fmtPct, D, ZERO } from "@/lib/num";
import { marginPct } from "@/lib/costing";
import { fmtDate, fmtDateLong, fromDate } from "@/lib/dates";
import { pdfDate } from "@/lib/pdf/template";
import { saleTotals } from "@/lib/margin";
import { dayEndKind } from "@/lib/day-end";
import { invoiceDues, settledOn } from "@/lib/settlements";
import { canEdit } from "@/lib/roles";

export default async function SaleDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const [v, user] = await Promise.all([
    db.voucher.findUnique({
      where: { id: Number((await params).id) },
      include: { returnOf: { select: { id: true, number: true } }, returns: { orderBy: { id: "asc" }, select: { id: true, number: true, amount: true, status: true } }, party: { select: { id: true, name: true, phone: true, town: true } }, payments: { include: { account: { select: { name: true } } } }, valueLines: { orderBy: { id: "asc" }, include: { group: { select: { name: true } }, ledger: { select: { name: true } } } }, lines: { orderBy: { id: "asc" }, include: { product: { select: { name: true, unit: true, group: { select: { name: true } } } } } } },
    }),
    getUser(),
  ]);
  if (!v || v.type !== "SALE") notFound();
  // receipts settled against it later, and what is still due
  const inv = (await invoiceDues(db, { ids: [v.id] }))[0];
  const later = inv ? (await settledOn(db, [v.id])).get(v.id) ?? [] : [];
  const credit = inv ? inv.due : D(v.amount).minus(D(v.paidAmount));
  const byValue = v.valueLines.length > 0;
  const lineNarr = v.valueLines.some((l) => l.narration.trim() !== "");
  // cost and profit only from the cost typed at the sale; lines without it are Cost pending
  const t = saleTotals([...v.valueLines.map((l) => ({ sales: Number(l.sales), cost: l.costEntered ? Number(l.cost) : null })), ...v.lines.map((l) => ({ sales: Number(l.amount), cost: l.enteredCost !== null ? Number(l.enteredCost) : null }))]);
  const pend = <span className="text-[12.5px] font-medium text-amber-700">Pending</span>;
  const gross = v.lines.reduce((a, l) => a.plus(l.rate !== null ? D(l.rate).times(D(l.qty)).toDecimalPlaces(2) : D(l.amount)), ZERO);
  const wholesale = v.channel === "WHOLESALE";
  const dayEnd = dayEndKind(v.note);
  const freight = D(v.freight);
  return (
    <>
      {(await searchParams).saved && <div className="no-print"><Notice>Saved {v.number}. Stock{v.partyId ? ", the customer's account" : ""} and cash/bank are updated.</Notice></div>}
      <div className="no-print">
      <PageHead
        title={v.isReturn ? `Sales return ${v.number}` : `${dayEnd === "WHOLESALE" ? "Wholesale day-end total" : dayEnd === "RETAIL" ? "Retail day-end total" : wholesale ? "Wholesale invoice" : "Retail sale"} ${v.number}`}
        sub={fmtDateLong(fromDate(v.date))}
        actions={
          <>
            {v.status === "ACTIVE" && !v.isReturn && <LinkButton href={dayEnd === "WHOLESALE" ? "/sales/wholesale-day-end" : dayEnd === "RETAIL" ? "/sales/day-end" : `/sales/new?type=${wholesale ? "wholesale" : "retail"}`} kind="brand">+ Another</LinkButton>}
            <ExportPdfButton href={`/api/pdf?doc=voucher&id=${v.id}`} label="Export invoice PDF" />
            <a href={`/api/pdf?doc=voucher&id=${v.id}&inline=1`} target="_blank" rel="noopener" className="no-print inline-flex min-h-10 items-center justify-center gap-1 rounded-lg border border-line bg-white px-3.5 text-sm font-semibold text-ink hover:bg-tint">Print invoice</a>
            {inv && v.partyId && credit.gt(0) && canEdit(user?.role) && <LinkButton href={`/money/new?type=RECEIPT&party=${v.partyId}&invoice=${v.id}`}>Receive payment</LinkButton>}
            {v.status === "ACTIVE" && !v.isReturn && <LinkButton href={`/sales/${v.id}/edit`}>Edit</LinkButton>}
            {v.status === "ACTIVE" && user?.role === "OWNER" && <CancelForm id={v.id} />}
          </>
        }
      />
      </div>
      {v.status === "CANCELLED" && <Notice tone="bad">Cancelled: {v.cancelReason}. Stock, the customer&apos;s account and cash/bank no longer include it.</Notice>}
      {v.isReturn && <div className="no-print"><Notice tone="info">Goods returned by the customer{v.returnOf ? <> from <Link className="font-semibold text-navy" href={`/sales/${v.returnOf.id}`}>{v.returnOf.number}</Link></> : ""}. Amounts are minus: they came back into stock, off sales, and off the Receivable (In); a refund is a minus amount received. To change it, cancel it and enter the return again in the app.</Notice></div>}
      {v.returns.length > 0 && <div className="no-print"><Notice tone="info">Returns from this sale: {v.returns.map((r, i) => <span key={r.id}>{i ? ", " : ""}<Link className={`font-semibold text-navy ${r.status !== "ACTIVE" ? "line-through" : ""}`} href={`/sales/${r.id}`}>{r.number}</Link> ({fmtMoney(r.amount)})</span>)}.</Notice></div>}
      <PrintLetterhead title={`${v.isReturn ? "Sales return" : "Sales invoice"}${v.status === "CANCELLED" ? " (cancelled)" : ""}`} number={v.number} date={pdfDate(fromDate(v.date))} to={v.party ? [v.party.name, v.party.town ?? "", v.party.phone ?? ""] : ["Walk-in customer"]} />
      <div className="no-print mb-4 grid gap-3 sm:grid-cols-4">
        <Card><div className="text-[13px] text-mute">Customer</div><div className="font-semibold">{v.party ? <Link className="text-navy" href={`/parties/${v.party.id}`}>{v.party.name}</Link> : dayEnd === "WHOLESALE" ? "All wholesale parties (day total)" : "Walk-in"}</div></Card>
        <Card><div className="text-[13px] text-mute">Total</div><div className="num font-semibold">{fmtMoney(v.amount)}</div></Card>
        <Card><div className="text-[13px] text-mute">Received</div><div className="num font-semibold">{v.payments.length ? v.payments.map((p) => `${p.account.name} ${fmtMoney(p.amount)}`).join(" · ") : inv?.settled.plus(inv.closed).gt(0) ? "" : "–"}{inv?.settled.gt(0) && <div>{v.payments.length ? "+ " : ""}{fmtMoney(inv.settled)} later</div>}{inv?.closed.gt(0) && <div>{v.payments.length || inv.settled.gt(0) ? "+ " : ""}{fmtMoney(inv.closed)} <span className="font-normal text-mute">marked</span></div>}</div></Card>
        <Card><div className="text-[13px] text-mute">{dayEnd === "WHOLESALE" ? "Not received with it" : v.isReturn ? "Credit" : "Due now"}</div><div className="num font-semibold">{credit.gt(0) ? <Tag tone="brand">{fmtMoney(credit)}</Tag> : <Tag>Paid</Tag>}</div></Card>
      </div>
      {inv?.closedOn && user?.role !== "OWNER" && <p className="no-print mb-4 text-sm text-mute">Marked as received on {fmtDate(inv.closedOn)}, without a receipt.</p>}
      {inv && user?.role === "OWNER" && (inv.closedOn || credit.gt(0)) && (
        <MarkReceived key={`${inv.closed}/${credit}`} id={v.id} closed={!credit.gt(0)} text={inv.closedOn ? `Marked as received on ${fmtDate(inv.closedOn)}, without a receipt.` : "Money for it already came, before invoice-wise receipts?"} />
      )}
      {later.length > 0 && (
        <div className="no-print mb-4">
          <h2 className="mb-2 font-semibold">Payments against this invoice</h2>
          <Table head={<tr><th className={th}>Receipt</th><th className={th}>Date</th><th className={th}>Received in</th><th className={thR}>Amount</th></tr>}>
            {v.payments.map((p) => <tr key={`s${p.id}`}><td>With the sale</td><td className="num">{fmtDate(fromDate(v.date))}</td><td>{p.account.name}</td><td className="num text-right">{fmtMoney(p.amount)}</td></tr>)}
            {later.map((x) => <tr key={x.receiptId}><td><Link className="font-medium text-navy" href={`/money/${x.receiptId}`}>{x.number}</Link></td><td className="num">{fmtDate(x.date)}</td><td>{x.account}</td><td className="num text-right">{fmtMoney(x.amount)}</td></tr>)}
          </Table>
        </div>
      )}
      {(t.costedLines > 0 || t.pendingLines > 0) && (
        <div className="no-print mb-4 grid gap-3 sm:grid-cols-4">
          <Card><div className="text-[13px] text-mute">Cost entered</div><div className="num font-semibold">{t.costedLines ? fmtMoney(t.totalCost) : "–"}</div></Card>
          <Card><div className="text-[13px] text-mute">Profit</div><div className={`num font-semibold ${t.profit < 0 ? "text-bad" : "text-good"}`}>{t.costedLines ? fmtMoney(t.profit) : "–"}</div></Card>
          <Card><div className="text-[13px] text-mute">Margin</div><div className="num font-semibold">{t.marginPct !== null ? `${t.marginPct.toFixed(1)}%` : "–"}</div></Card>
          <Card><div className="text-[13px] text-mute">Cost status</div><div className="font-semibold">{t.complete ? <Tag tone="good">Entered</Tag> : <Tag tone="brand">{t.costedLines ? `Pending on ${fmtMoney(t.pendingSales)}` : "Cost pending"}</Tag>}</div></Card>
        </div>
      )}
      {!t.complete && v.status === "ACTIVE" && !v.isReturn && <div className="no-print mb-3 text-[13px] text-mute">Cost &amp; margin are optional. <Link className="font-semibold text-navy" href={`/sales/${v.id}/edit`}>Edit the sale</Link> to add the cost price or margin; until then profit leaves out the lines marked Pending. Customers never see cost or margin on the invoice.</div>}
      {byValue && v.note && <div className="mb-3 rounded-xl border border-line bg-white p-3 text-sm"><div className="text-[13px] text-mute">Narration</div><p className="whitespace-pre-line">{v.note}</p></div>}
      {byValue ? (
        <Table
          head={<tr><th className={`${th} no-print`}>Group</th><th className={th}>Item</th><th className={thR}>Qty</th><th className={thR}>Price</th>{lineNarr && <th className={th}>Narration</th>}<th className={thR}>Total</th><th className={`${thR} no-print`}>Cost</th><th className={`${thR} no-print`}>Profit</th><th className={`${thR} no-print`}>Margin</th></tr>}
          foot={<>{!freight.isZero() && <tr><td className="no-print" /><td colSpan={lineNarr ? 4 : 3}>Freight / transport</td><td className="num text-right">{fmtMoney(freight)}</td><td className="no-print" /><td className="no-print" /><td className="no-print" /></tr>}<tr><td className="no-print" /><td colSpan={lineNarr ? 4 : 3}>Total</td><td className="num text-right">{fmtMoney(v.amount)}</td><td className="num no-print text-right">{t.costedLines ? fmtMoney(t.totalCost) : pend}</td><td className="num no-print text-right">{t.costedLines ? fmtMoney(t.profit) : ""}</td><td className="num no-print text-right">{t.marginPct !== null ? `${t.marginPct.toFixed(1)}%` : ""}</td></tr></>}
        >
          {v.valueLines.map((l) => (
            <tr key={l.id}>
              <td className="no-print">{l.group.name}</td>
              <td>{l.item ?? (lineNarr ? "" : <span className="print-only">{l.group.name}</span>)}</td>
              <td className="num text-right">{l.qty !== null ? `${fmtQty(l.qty)} ${l.unit ?? ""}` : ""}</td>
              <td className="num text-right">{l.rate !== null ? fmtMoney(l.rate) : ""}</td>
              {lineNarr && <td>{l.narration}</td>}
              <td className="num text-right">{fmtMoney(l.sales)}</td>
              <td className="num no-print text-right">{l.costEntered ? fmtMoney(l.cost) : pend}</td>
              <td className="num no-print text-right">{l.costEntered ? fmtMoney(D(l.sales).minus(D(l.cost))) : ""}</td>
              <td className="num no-print text-right">{l.costEntered ? fmtPct(marginPct(D(l.sales).minus(D(l.cost)), D(l.sales))) : ""}</td>
            </tr>
          ))}
        </Table>
      ) : (
      <Table
        head={<tr><th className={th}>Item</th><th className={`${th} no-print`}>Group</th><th className={thR}>Qty</th><th className={thR}>Price</th><th className={thR}>Amount</th><th className={`${thR} no-print`}>Cost</th><th className={`${thR} no-print`}>Profit</th></tr>}
        foot={
          <>
            {!D(v.discount).isZero() && <tr><td colSpan={3}>Discount</td><td className="no-print" /><td className="num text-right">−{fmtMoney(v.discount)}</td><td className="no-print" /><td className="no-print" /></tr>}
            {!freight.isZero() && <tr><td colSpan={3}>Freight / transport</td><td className="no-print" /><td className="num text-right">{fmtMoney(freight)}</td><td className="no-print" /><td className="no-print" /></tr>}
            <tr><td colSpan={3}>Total</td><td className="no-print" /><td className="num text-right">{fmtMoney(v.amount)}</td><td className="num no-print text-right">{t.costedLines ? fmtMoney(t.totalCost) : pend}</td><td className="num no-print text-right">{t.costedLines ? fmtMoney(t.profit) : ""}</td></tr>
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
              <td className="num no-print text-right">{l.enteredCost !== null ? fmtMoney(l.enteredCost) : pend}</td>
              <td className="num no-print text-right">{l.enteredCost !== null ? fmtMoney(D(l.amount).minus(D(l.enteredCost))) : ""}</td>
            </tr>
          );
        })}
      </Table>
      )}
      {!byValue && !gross.eq(D(v.amount).minus(freight).plus(D(v.discount))) && <p className="no-print mt-1 text-xs text-mute">Line amounts are before the discount; profit is after it.</p>}
      <div className="print-only mt-3">Received: {v.payments.length ? v.payments.map((p) => `${p.account.name} ${fmtMoney(p.amount)}`).join(", ") : later.length || inv?.closed.gt(0) ? "" : "nil"}{later.map((x, i) => `${i || v.payments.length ? ", " : ""}${x.number} ${x.account} ${fmtMoney(x.amount)}`).join("")}{inv?.closed.gt(0) ? `${v.payments.length || later.length ? ", " : ""}earlier ${fmtMoney(inv.closed)}` : ""}{credit.gt(0) ? ` · Balance due ${fmtMoney(credit)}` : ""}</div>
      {!byValue && v.note && <p className="mt-3 text-sm text-mute">{v.note}</p>}
      <PrintFooterNote />
      <div className="no-print"><History entity="voucher" entityId={v.id} /></div>
    </>
  );
}
