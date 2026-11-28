import { notFound } from "next/navigation";
import Link from "next/link";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { closingView, isDateLocked, lastClosedDate } from "@/lib/ledger";
import { productOpts, groupOpts, partyOpts, accountOpts } from "@/lib/options";
import { getSettings } from "@/lib/settings";
import { ClosingForm } from "@/components/closing-form";
import { ReopenForm } from "@/components/cancel-form";
import { History } from "@/components/history";
import { PageHead, Tag, Notice, Table, Stat, btnGhost } from "@/components/ui";
import { isDateStr, addDays, fmtDateLong, todayStr } from "@/lib/dates";
import { fmtMoney, fmtQty, fmtPct, D } from "@/lib/num";
import { marginPct, markupPct } from "@/lib/costing";

const MODE_LABEL = { SALES: "Sales ₹", PROFIT: "Profit ₹", MARGIN_PCT: "Margin %", MARKUP_PCT: "Markup %" } as const;

export default async function ClosingPage({ params }: { params: Promise<{ date: string }> }) {
  const { date } = await params;
  if (!isDateStr(date)) notFound();
  const [v, user, products, groups, accounts, customers, settings, locked, lastClosed, openEarlier, allAccounts] = await Promise.all([
    closingView(date),
    getUser(),
    productOpts(),
    groupOpts(),
    accountOpts(),
    partyOpts("CUSTOMER"),
    getSettings(),
    isDateLocked(date),
    lastClosedDate(),
    db.dayClosing.findFirst({ where: { status: "OPEN", date: { lt: new Date(date + "T00:00:00Z") } }, orderBy: { date: "asc" }, select: { date: true } }),
    db.account.findMany({ select: { id: true, name: true } }),
  ]);
  const closed = v.status === "CLOSED";
  const accName = Object.fromEntries(allAccounts.map((a) => [a.id, a.name]));
  const pname = Object.fromEntries(v.rows.map((r) => [r.productId, r.productName]));

  return (
    <>
      <PageHead
        title="Daily closing"
        sub={
          <span className="flex flex-wrap items-center gap-2">
            {fmtDateLong(date)} {closed ? <Tag tone="good">Closed</Tag> : locked ? <Tag tone="mute">Locked</Tag> : <Tag tone="brand">Open</Tag>}
            {v.closing?.holiday && <Tag tone="mute">Shop closed</Tag>}
          </span>
        }
        actions={
          <>
            <Link className={btnGhost} href={`/closing/${addDays(date, -1)}`}>← Prev</Link>
            <form action="/closing/go" className="flex gap-1">
              <input type="date" name="d" defaultValue={date} className="min-h-10 rounded-lg border border-line px-2" />
              <button className={btnGhost}>Go</button>
            </form>
            {date < todayStr() && <Link className={btnGhost} href={`/closing/${addDays(date, 1)}`}>Next →</Link>}
            {(closed || locked) && user?.role === "OWNER" && <ReopenForm date={date} />}
          </>
        }
      />
      {openEarlier && !closed && <Notice tone="info">{`${openEarlier.date.toISOString().slice(0, 10)} is still open. Days close in order, so close that one first.`} <Link className="underline" href={`/closing/${openEarlier.date.toISOString().slice(0, 10)}`}>Go there</Link></Notice>}
      {v.shortages.length > 0 && <Notice tone="bad">Sold more than available: {v.shortages.map((s) => `${s.productName} (short ${fmtQty(s.closingQty.neg())})`).join(", ")}. A missing purchase or a stock count will fix it.</Notice>}

      {closed || locked ? (
        <>
          {locked && !closed && <Notice tone="info">This date is before the last closed day ({lastClosed}). The owner can reopen it to make changes.</Notice>}
          <div className="mb-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
            <Stat label="Sales" value={fmtMoney(v.totals.all.sales)} sub={`Retail ${fmtMoney(v.totals.retail.sales)} · Wholesale ${fmtMoney(v.totals.wholesale.sales)}`} tone="tint" />
            <Stat label="Cost of sales" value={fmtMoney(v.totals.all.cost)} />
            <Stat label="Gross profit" value={fmtMoney(v.totals.all.profit)} sub={`Margin ${fmtPct(marginPct(v.totals.all.profit, v.totals.all.sales))} · Markup ${fmtPct(markupPct(v.totals.all.profit, v.totals.all.cost))}`} tone="tint" />
            <Stat label="Closing stock value" value={fmtMoney(v.stockValue)} />
          </div>
          <Table head={<tr className="[&>th]:px-3 [&>th]:py-2"><th>Product</th><th className="text-right">Opening</th><th className="text-right">Purchased</th><th className="text-right">Purch. amt</th><th className="text-right">Avg cost</th><th className="text-right">Sold</th><th className="text-right">Sales</th><th className="text-right">Cost</th><th className="text-right">Profit</th><th className="text-right">Closing</th><th className="text-right">Closing value</th></tr>}>
            {v.rows.map((r) => (
              <tr key={r.productId} className={r.closingQty.isNegative() ? "bg-red-50" : ""}>
                <td>{r.productName}</td>
                <td className="num text-right">{fmtQty(r.openingQty)}</td>
                <td className="num text-right">{r.inQty.isZero() ? "" : fmtQty(r.inQty)}</td>
                <td className="num text-right">{r.inValue.isZero() ? "" : fmtMoney(r.inValue)}</td>
                <td className="num text-right">{r.avgCost.toFixed(4)}</td>
                <td className="num text-right">{r.soldQty.isZero() ? "" : fmtQty(r.soldQty)}</td>
                <td className="num text-right">{r.sales.isZero() ? "" : fmtMoney(r.sales)}</td>
                <td className="num text-right">{r.costOfSales.isZero() ? "" : fmtMoney(r.costOfSales)}</td>
                <td className="num text-right">{r.sales.isZero() ? "" : fmtMoney(r.profit)}</td>
                <td className="num text-right">{fmtQty(r.closingQty)}</td>
                <td className="num text-right">{fmtMoney(r.closingValue)}</td>
              </tr>
            ))}
          </Table>
          {v.lines.length > 0 && (
            <div className="mt-4">
              <h2 className="mb-2 font-semibold">Sale lines as entered</h2>
              <Table head={<tr className="[&>th]:px-3 [&>th]:py-2"><th>Product</th><th>Channel</th><th className="text-right">Qty</th><th>Entered as</th><th className="text-right">Sales</th><th className="text-right">Profit</th></tr>}>
                {v.lines.map((l) => (
                  <tr key={l.id}>
                    <td>{pname[l.productId] ?? l.productId}</td>
                    <td>{l.channel === "RETAIL" ? "Retail" : "Wholesale"}</td>
                    <td className="num text-right">{fmtQty(l.qty)}</td>
                    <td>{MODE_LABEL[l.inputMode]} {l.inputMode.endsWith("PCT") ? l.inputValue.toString() + "%" : fmtMoney(l.inputValue)}</td>
                    <td className="num text-right">{fmtMoney(l.sales)}</td>
                    <td className="num text-right">{fmtMoney(l.profit)}</td>
                  </tr>
                ))}
              </Table>
            </div>
          )}
          <p className="mt-3 text-sm text-mute">
            Received: {v.closing?.receipts.map((r) => `${accName[r.accountId]} ${fmtMoney(r.amount)}`).join(" · ") || "–"}
            {v.closing?.credits.length ? <> · Credit: {v.closing.credits.map((c) => `${c.party.name} ${fmtMoney(c.amount)}`).join(", ")}</> : null}
            {v.closing?.note && <> · {v.closing.note}</>}
          </p>
        </>
      ) : (
        <ClosingForm
          key={v.closing?.updatedAt.toISOString() ?? "new"}
          date={date}
          rows={v.rows.map((r) => ({
            productId: r.productId,
            groupId: r.groupId,
            productName: r.productName,
            unit: r.unit,
            openingQty: r.openingQty.toNumber(),
            openingValue: r.openingValue.toNumber(),
            inQty: r.inQty.toNumber(),
            inValue: r.inValue.toNumber(),
            avgCost: r.avgCost.toNumber(),
            adjQty: r.adjQty.toNumber(),
          }))}
          lines={v.lines.map((l) => ({ productId: l.productId, channel: l.channel, qty: l.qty.toString(), inputMode: l.inputMode, inputValue: l.inputValue.toString() }))}
          products={products}
          groups={groups}
          accounts={accounts}
          customers={customers}
          receipts={(v.closing?.receipts ?? []).map((r) => ({ accountId: r.accountId, amount: D(r.amount).toString() }))}
          credits={(v.closing?.credits ?? []).map((c) => ({ partyId: c.partyId, amount: D(c.amount).toString() }))}
          defaultMode={settings.defaultInputMode as "SALES"}
          holiday={v.closing?.holiday ?? false}
          note={v.closing?.note ?? ""}
        />
      )}
      {v.closing && <History entity="day" entityId={v.closing.id} />}
    </>
  );
}
