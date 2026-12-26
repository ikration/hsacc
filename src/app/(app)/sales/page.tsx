import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { invoiceDues } from "@/lib/settlements";
import { db } from "@/lib/db";
import { salesSummary } from "@/lib/ledger";
import { PageHead, LinkButton, Table, th, thR, Tag, Empty, Stat, inputCls, statsRow, MList, MRow } from "@/components/ui";
import { Filters } from "@/components/filters";
import { fmtMoney, fmtPct, D } from "@/lib/num";
import { marginPct } from "@/lib/costing";
import { saleCostStatus } from "@/lib/sale-profit";
import { fmtDate, toDate, todayStr, monthStart, isDateStr } from "@/lib/dates";
import { partyOpts, groupOpts } from "@/lib/options";
import { SearchSelectField } from "@/components/search-select";
import { ExportPdfButton } from "@/components/export-pdf-button";
import { dayEndKind } from "@/lib/day-end";

const PAGE = 50;

export default async function SalesHistory({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const today = todayStr();
  const from = isDateStr(sp.from) ? sp.from : monthStart(today);
  const to = isDateStr(sp.to) ? sp.to : today;
  const channel = sp.channel === "RETAIL" || sp.channel === "WHOLESALE" ? sp.channel : undefined;
  const partyId = sp.party ? Number(sp.party) || undefined : undefined;
  const groupId = sp.group ? Number(sp.group) || undefined : undefined;
  const item = sp.item?.trim();
  const q = sp.q?.trim();
  const page = Math.max(1, Number(sp.page) || 1);

  const where: Prisma.VoucherWhereInput = {
    type: "SALE",
    date: { gte: toDate(from), lte: toDate(to) },
    ...(channel ? { channel } : {}),
    ...(partyId ? { partyId } : {}),
    ...(q ? { number: { contains: q, mode: "insensitive" } } : {}),
    ...(item ? { OR: [{ lines: { some: { ...(groupId ? { groupId } : {}), product: { name: { contains: item, mode: "insensitive" } } } } }, { valueLines: { some: { ...(groupId ? { groupId } : {}), narration: { contains: item, mode: "insensitive" } } } }] } : groupId ? { OR: [{ lines: { some: { groupId } } }, { valueLines: { some: { groupId } } }] } : {}),
  };
  // imported day totals and old daily closings have no customer, item or invoice number
  const showDays = !partyId && !groupId && !item && !q;

  const [rows, count, sum, customers, groups, dayTotals, closings] = await Promise.all([
    db.voucher.findMany({
      where,
      select: { id: true, number: true, date: true, channel: true, amount: true, paidAmount: true, status: true, isReturn: true, note: true, party: { select: { name: true } }, lines: { select: { qty: true, product: { select: { name: true } } }, take: 4 }, valueLines: { select: { narration: true, sales: true, group: { select: { name: true } } }, take: 4 } },
      orderBy: [{ date: "desc" }, { id: "desc" }],
      skip: (page - 1) * PAGE,
      take: PAGE,
    }),
    db.voucher.count({ where }),
    salesSummary(from, to),
    partyOpts("CUSTOMER"),
    groupOpts(),
    showDays ? db.dailySalesTotal.findMany({ where: { date: { gte: toDate(from), lte: toDate(to) }, ...(channel ? { channel } : {}) }, include: { account: { select: { name: true } } }, orderBy: [{ date: "desc" }, { channel: "asc" }], take: 200 }) : [],
    showDays ? db.dayClosing.findMany({ where: { date: { gte: toDate(from), lte: toDate(to) }, saleLines: { some: channel ? { channel } : {} } }, select: { date: true, status: true }, orderBy: { date: "desc" }, take: 200 }) : [],
  ]);
  const pages = Math.max(1, Math.ceil(count / PAGE));
  // what is still due now, after receipts settled against the invoice later
  const dues = new Map((await invoiceDues(db, { ids: rows.map((r) => r.id) })).map((x) => [x.id, x]));
  const dueOf = (r: { id: number; amount: Prisma.Decimal; paidAmount: Prisma.Decimal }) => dues.get(r.id)?.due ?? D(r.amount).minus(D(r.paidAmount));
  const costs = await saleCostStatus(rows.map((r) => r.id));
  const profitCell = (id: number) => {
    const c = costs.get(id);
    if (!c) return "";
    if (c.pendingLines === c.lines) return <span className="text-[12.5px] font-medium text-amber-700">Cost pending</span>;
    return <span className={c.profit.isNegative() ? "text-bad" : ""}>{fmtMoney(c.profit)}{c.pendingLines ? <span className="ml-1 text-[12px] text-amber-700">+ pending</span> : null}</span>;
  };
  const qs = (p: number) => {
    const u = new URLSearchParams({ ...sp, page: String(p) });
    return `/sales?${u.toString()}`;
  };

  return (
    <>
      <PageHead
        title="Sales"
        sub={`${fmtDate(from)} to ${fmtDate(to)}`}
        actions={
          <>
            <ExportPdfButton href={"/api/pdf?" + new URLSearchParams({ doc: "sales", from, to, ...(channel ? { channel } : {}), ...(partyId ? { party: String(partyId) } : {}), ...(groupId ? { group: String(groupId) } : {}), ...(item ? { item } : {}), ...(q ? { q } : {}) }).toString()} />
            <LinkButton href="/sales/day-end" kind="brand">+ Retail day-end</LinkButton>
            <LinkButton href="/sales/wholesale-day-end" kind="brand">+ Wholesale day-end</LinkButton>
            <LinkButton href="/sales/new?type=retail">+ Retail sale</LinkButton>
            <LinkButton href="/sales/new?type=wholesale">+ Wholesale sale</LinkButton>
          </>
        }
      />
      <div className={statsRow(4)}>
        <Stat label="Retail sales" value={fmtMoney(sum.retail)} tone="tint" />
        <Stat label="Wholesale sales" value={fmtMoney(sum.wholesale)} tone="tint" />
        <Stat label="Total sales" value={fmtMoney(sum.total)} sub={<>Profit {fmtMoney(sum.profit)}{sum.costedSales.gt(0) ? ` · ${fmtPct(marginPct(sum.profit, sum.costedSales))}` : ""}{sum.pendingSales.gt(0) && <Link className="block text-amber-700 underline-offset-2 hover:underline" href={`/reports?tab=profit&from=${from}&to=${to}&cost=pending`}>{fmtMoney(sum.pendingSales)} cost pending</Link>}</>} />
        <Stat label="Paid by" value={<span className="text-base">Cash {fmtMoney(sum.cash)}</span>} sub={<>Bank {fmtMoney(sum.bank)} · Credit {fmtMoney(sum.credit)}{sum.unlinked.gt(0) ? ` · not linked ${fmtMoney(sum.unlinked)}` : ""}</>} />
      </div>
      <Filters
        from={from}
        to={to}
        q={q}
        parties={customers}
        partyId={partyId}
        partyLabel="Customer"
        hideSearch
        extra={
          <>
            <label className="flex flex-col text-[13px] text-mute">Type
              <select name="channel" defaultValue={channel ?? ""} className={`${inputCls} mt-1 w-36!`}>
                <option value="">All</option>
                <option value="RETAIL">Retail</option>
                <option value="WHOLESALE">Wholesale</option>
              </select>
            </label>
            <label className="flex flex-col text-[13px] text-mute">Group
              <SearchSelectField name="group" defaultValue={groupId ? Number(groupId) : null} options={groups.map((g) => ({ id: g.id, name: g.name }))} emptyLabel="All" placeholder="All" className="mt-1 w-44" ariaLabel="Group" />
            </label>
            <label className="flex flex-col text-[13px] text-mute">Item / narration<input name="item" defaultValue={item} placeholder="e.g. Khaad maal" className={`${inputCls} mt-1 w-40!`} /></label>
            <label className="flex flex-col text-[13px] text-mute">Invoice no.<input name="q" defaultValue={q} placeholder="S-…" className={`${inputCls} mt-1 w-32!`} /></label>
          </>
        }
      />
      {rows.length === 0 && dayTotals.length === 0 && closings.length === 0 ? (
        <Empty>
          No sales found for these filters. <Link className="text-navy underline" href="/sales/new?type=retail">Add your first sale</Link>.
        </Empty>
      ) : (
        <>
          {rows.length > 0 && (
            <Table
              mobile={
                <MList>
                  {rows.map((r) => {
                    const due = dueOf(r);
                    return (
                      <MRow
                        key={r.id}
                        href={`/sales/${r.id}`}
                        off={r.status === "CANCELLED"}
                        title={r.party?.name ?? (r.channel === "WHOLESALE" ? "Wholesale" : "Retail sales")}
                        sub={`${fmtDate(r.date)} · ${r.number}${r.isReturn ? " · Return" : ""} · ${[...r.valueLines.map((l) => l.group.name), ...r.lines.map((l) => l.product.name)].join(", ")}`}
                        amount={fmtMoney(r.amount)}
                        tone="sale"
                        tag={r.status === "CANCELLED" ? <Tag tone="mute">Cancelled</Tag> : due.gt(0) ? <Tag tone="brand">{r.party ? "Due" : "Credit"} {fmtMoney(due)}</Tag> : undefined}
                      />
                    );
                  })}
                </MList>
              }
              head={<tr><th className={th}>Date</th><th className={th}>No.</th><th className={th}>Type</th><th className={th}>Customer</th><th className={th}>Items</th><th className={thR}>Total</th><th className={`${thR} no-print`}>Profit</th><th className={th}>Payment</th><th className={`${th} no-print`}><span className="sr-only">PDF</span></th></tr>}>
              {rows.map((r) => {
                const due = dueOf(r);
                return (
                  <tr key={r.id} className={r.status === "CANCELLED" ? "text-mute line-through" : ""}>
                    <td className="num whitespace-nowrap">{fmtDate(r.date)}</td>
                    <td><Link className="font-medium text-navy underline-offset-2 hover:underline" href={`/sales/${r.id}`}>{r.number}</Link>{r.isReturn && <> <Tag tone="bad">Return</Tag></>}</td>
                    <td>{r.channel === "WHOLESALE" ? "Wholesale" : "Retail"}{dayEndKind(r.note) ? <span className="ml-1 rounded bg-tint px-1.5 py-0.5 text-[11px] font-semibold text-navy">Day total</span> : null}</td>
                    <td>{r.party?.name ?? (dayEndKind(r.note) === "WHOLESALE" ? "All parties" : "Walk-in")}</td>
                    <td className="max-w-[260px] truncate">{[...r.valueLines.map((l) => `${l.group.name}${l.narration ? `: ${l.narration}` : ""}`), ...r.lines.map((l) => `${l.product.name} ${D(l.qty).toString()}`)].join(", ")}</td>
                    <td className="num text-right">{fmtMoney(r.amount)}</td>
                    <td className="num no-print text-right">{r.status === "ACTIVE" ? profitCell(r.id) : ""}</td>
                    <td>{r.status === "CANCELLED" ? <Tag tone="mute">Cancelled</Tag> : due.gt(0) ? <Tag tone="brand">{r.party ? "Due" : "Credit"} {fmtMoney(due)}</Tag> : <Tag>Paid</Tag>}</td>
                    <td className="no-print"><ExportPdfButton compact href={`/api/pdf?doc=voucher&id=${r.id}`} label={`Export ${r.number} as PDF`} /></td>
                  </tr>
                );
              })}
            </Table>
          )}
          {pages > 1 && (
            <div className="mt-2 flex items-center gap-3 text-sm">
              {page > 1 && <Link className="text-navy underline" href={qs(page - 1)}>← Newer</Link>}
              <span className="text-mute">Page {page} of {pages} · {count} sales</span>
              {page < pages && <Link className="text-navy underline" href={qs(page + 1)}>Older →</Link>}
            </div>
          )}
          {dayTotals.length > 0 && (
            <>
              <h2 className="mt-5 mb-2 font-semibold">Day totals from WhatsApp (not split by item)</h2>
              <Table head={<tr><th className={th}>Date</th><th className={th}>Type</th><th className={thR}>Sales</th><th className={thR}>Profit</th><th className={th}>Money went to</th></tr>}>
                {dayTotals.map((t) => (
                  <tr key={t.id}>
                    <td className="num">{fmtDate(t.date)}</td>
                    <td>{t.channel === "WHOLESALE" ? "Wholesale" : "Retail"}</td>
                    <td className="num text-right">{fmtMoney(t.sales)}</td>
                    <td className="num text-right">{fmtMoney(t.profit)}</td>
                    <td>{t.account?.name ?? <span className="text-mute">Not posted to cash/bank</span>}</td>
                  </tr>
                ))}
              </Table>
            </>
          )}
          {closings.length > 0 && (
            <>
              <h2 className="mt-5 mb-2 font-semibold">Older daily closings</h2>
              <div className="flex flex-wrap gap-2 text-sm">
                {closings.map((c) => (
                  <Link key={c.date.toISOString()} className="rounded-lg border border-line bg-white px-2.5 py-1 text-navy hover:bg-tint" href={`/closing/${c.date.toISOString().slice(0, 10)}`}>{fmtDate(c.date)}</Link>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </>
  );
}
