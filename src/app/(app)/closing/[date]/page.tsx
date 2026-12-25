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
import { DayNav } from "@/components/day-nav";
import { PageHead, Tag, Notice, Table, Section, Stat, Stats, MList, MRow, th, thR } from "@/components/ui";
import { isDateStr, addDays, fmtDate, fmtDateLong, todayStr } from "@/lib/dates";
import { fmtMoney, fmtQty, fmtPct, D, type Decimal } from "@/lib/num";
import { marginPct, markupPct } from "@/lib/costing";

const MODE_LABEL = { SALES: "Sales", PROFIT: "Profit", MARGIN_PCT: "Margin", MARKUP_PCT: "Markup" } as const;

/** What was typed for a sale line when it wasn't the sales amount, e.g. "Markup 18%". */
const enteredAs = (l: { inputMode: keyof typeof MODE_LABEL; inputValue: Decimal }) => `${MODE_LABEL[l.inputMode]} ${l.inputMode.endsWith("PCT") ? l.inputValue.toString() + "%" : fmtMoney(l.inputValue)}`;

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

  const openDay = openEarlier?.date.toISOString().slice(0, 10);
  const received = (v.closing?.receipts ?? []).filter((r) => !D(r.amount).isZero());
  const credits = v.closing?.credits ?? [];
  const shorts = v.shortages.map((s) => `${s.productName} (short ${fmtQty(s.closingQty.neg())})`);
  const dash = <span className="text-[#c3c9d4]">–</span>;
  const under = "text-[12.5px] text-mute";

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
            <DayNav base="/closing" date={date} prev={addDays(date, -1)} next={date < todayStr() ? addDays(date, 1) : undefined} max={todayStr()} />
            {(closed || locked) && user?.role === "OWNER" && <ReopenForm date={date} />}
          </>
        }
      />
      {openDay && !closed && <Notice tone="info">{fmtDate(openDay)} is still open. Days close in order, so close that one first. <Link className="font-semibold underline" href={`/closing/${openDay}`}>Open {fmtDate(openDay)}</Link></Notice>}
      {shorts.length > 0 && (
        <Notice tone="bad">
          <div className="font-semibold">Sold more than available</div>
          {shorts.length <= 3 ? (
            <div>{shorts.join(", ")}</div>
          ) : (
            <details>
              <summary className="cursor-pointer">{shorts.length} items. Tap to see them.</summary>
              <div className="mt-1">{shorts.join(", ")}</div>
            </details>
          )}
          <div>A missing purchase or a stock count will fix it.</div>
        </Notice>
      )}

      {closed || locked ? (
        <div className="space-y-4">
          {locked && !closed && <Notice tone="info">This date is before the last closed day ({lastClosed && fmtDate(lastClosed)}). The owner can reopen it to make changes.</Notice>}
          <Stats cols={5}>
            <Stat bare label="Sales" value={fmtMoney(v.totals.all.sales)} tone="sale" sub={`Cost ${fmtMoney(v.totals.all.cost)}`} />
            <Stat bare label="Retail" value={fmtMoney(v.totals.retail.sales)} sub={`Profit ${fmtMoney(v.totals.retail.profit)}`} />
            <Stat bare label="Wholesale" value={fmtMoney(v.totals.wholesale.sales)} sub={`Profit ${fmtMoney(v.totals.wholesale.profit)}`} />
            <Stat bare label="Gross profit" value={fmtMoney(v.totals.all.profit)} tone={v.totals.all.profit.isNegative() ? "bad" : "good"} sub={<span className="whitespace-normal">Margin {fmtPct(marginPct(v.totals.all.profit, v.totals.all.sales))} · <span className="inline-block">Markup {fmtPct(markupPct(v.totals.all.profit, v.totals.all.cost))}</span></span>} />
            <Stat bare label="Closing stock value" value={fmtMoney(v.stockValue)} />
          </Stats>

          <div className={`grid items-start gap-4 ${v.lines.length > 0 ? "xl:grid-cols-[minmax(0,1fr)_320px]" : ""}`}>
            {v.lines.length > 0 && (
              <section>
                <h2 className="mb-2 text-[15px] font-semibold">Items sold</h2>
                <Table
                  head={<tr><th className={th}>Item</th><th className={th}>Type</th><th className={thR}>Qty</th><th className={thR}>Sales</th><th className={thR}>Profit</th></tr>}
                  mobile={
                    <MList>
                      {v.lines.map((l) => (
                        <MRow
                          key={l.id}
                          title={pname[l.productId] ?? l.productId}
                          sub={`${l.channel === "RETAIL" ? "Retail" : "Wholesale"} · ${fmtQty(l.qty)}${l.inputMode === "SALES" ? "" : ` · ${enteredAs(l)}`}`}
                          amount={fmtMoney(l.sales)}
                          tag={<span className={`num text-[12.5px] ${l.profit.isNegative() ? "text-bad" : "text-good"}`}>Profit {fmtMoney(l.profit)}</span>}
                        />
                      ))}
                    </MList>
                  }
                >
                  {v.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="font-medium">{pname[l.productId] ?? l.productId}</td>
                      <td>{l.channel === "RETAIL" ? "Retail" : "Wholesale"}</td>
                      <td className="num text-right">{fmtQty(l.qty)}</td>
                      <td className="num text-right">
                        {fmtMoney(l.sales)}
                        {l.inputMode !== "SALES" && <div className={under}>typed as {enteredAs(l)}</div>}
                      </td>
                      <td className={`num text-right ${l.profit.isNegative() ? "text-bad" : "text-good"}`}>{fmtMoney(l.profit)}</td>
                    </tr>
                  ))}
                </Table>
              </section>
            )}
            <section>
              <h2 className="mb-2 text-[15px] font-semibold">Money</h2>
              <Section>
                <dl className="space-y-2.5 text-sm">
                  {received.map((r) => (
                    <div key={r.id} className="flex justify-between gap-3"><dt className="text-mute">{accName[r.accountId]}</dt><dd className="num font-medium">{fmtMoney(r.amount)}</dd></div>
                  ))}
                  {credits.map((c) => (
                    <div key={c.id} className="flex justify-between gap-3"><dt className="min-w-0 text-mute">{c.party.name} <span className="text-[12.5px]">(credit)</span></dt><dd className="num font-medium text-bad">{fmtMoney(c.amount)}</dd></div>
                  ))}
                  {received.length + credits.length === 0 && <div className="text-mute">No money entered for this day.</div>}
                </dl>
                {v.closing?.note && <p className="mt-3 border-t border-line pt-3 text-sm"><span className="text-mute">Note:</span> {v.closing.note}</p>}
              </Section>
            </section>
          </div>

          <section>
            <h2 className="mb-2 text-[15px] font-semibold">Stock for the day</h2>
            <Table
              head={<tr><th className={th}>Item</th><th className={thR}>Opening</th><th className={thR}>Bought</th><th className={thR}>Sold</th><th className={thR}>Closing</th><th className={thR}>Avg cost</th><th className={thR}>Sales</th><th className={thR}>Profit</th><th className={thR}>Closing value</th></tr>}
              mobile={
                <MList>
                  {v.rows.map((r) => (
                    <MRow
                      key={r.productId}
                      title={r.productName}
                      sub={[`Opening ${fmtQty(r.openingQty)}`, r.inQty.isZero() ? "" : `bought ${fmtQty(r.inQty)}`, r.soldQty.isZero() ? "" : `sold ${fmtQty(r.soldQty)}`].filter(Boolean).join(" · ")}
                      amount={`${fmtQty(r.closingQty)} ${r.unit}`}
                      tone={r.closingQty.isNegative() ? "bad" : undefined}
                      tag={<span className="num text-[12.5px] text-mute">{fmtMoney(r.closingValue)}</span>}
                    />
                  ))}
                </MList>
              }
            >
              {v.rows.map((r) => (
                <tr key={r.productId} className={r.closingQty.isNegative() ? "bg-red-50" : ""}>
                  <td><span className="font-medium">{r.productName}</span> <span className={under}>{r.unit}</span></td>
                  <td className="num text-right">{fmtQty(r.openingQty)}</td>
                  <td className="num text-right">{r.inQty.isZero() ? dash : <>{fmtQty(r.inQty)}<div className={under}>{fmtMoney(r.inValue)}</div></>}</td>
                  <td className="num text-right">{r.soldQty.isZero() ? dash : fmtQty(r.soldQty)}</td>
                  <td className={`num text-right font-medium ${r.closingQty.isNegative() ? "text-danger" : ""}`}>{fmtQty(r.closingQty)}</td>
                  <td className="num text-right" title={r.avgCost.toFixed(4)}>{fmtMoney(r.avgCost)}</td>
                  <td className="num text-right">{r.sales.isZero() ? dash : <>{fmtMoney(r.sales)}<div className={under}>cost {fmtMoney(r.costOfSales)}</div></>}</td>
                  <td className="num text-right">{r.sales.isZero() ? dash : <span className={r.profit.isNegative() ? "text-bad" : "text-good"}>{fmtMoney(r.profit)}</span>}</td>
                  <td className="num text-right">{fmtMoney(r.closingValue)}</td>
                </tr>
              ))}
            </Table>
          </section>
        </div>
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
