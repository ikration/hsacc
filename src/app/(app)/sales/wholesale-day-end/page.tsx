import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHead, Empty, LinkButton } from "@/components/ui";
import { WholesaleDayEndForm } from "@/components/wholesale-day-end-form";
import { ExportPdfButton } from "@/components/export-pdf-button";
import { groupOpts } from "@/lib/options";
import { db } from "@/lib/db";
import { addDays, fmtDate, fromDate, todayStr } from "@/lib/dates";
import { D, fmtMoney } from "@/lib/num";
import { DAY_END_ITEM, dayEndKind, WHOLESALE_DAY_END_NOTE, wholesaleNotes } from "@/lib/day-end";

/** Wholesale day-end total: the day's wholesale sales in one entry, with an optional cost / margin. ?id= edits one. */
export default async function WholesaleDayEnd({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const id = Number(sp.id) || 0;
  const today = todayStr();
  const since = addDays(today, -45);
  const [groups, accounts, last, edit, recent, invoices] = await Promise.all([
    groupOpts(),
    db.account.findMany({ where: { active: true }, select: { id: true, name: true, type: true }, orderBy: { id: "asc" } }),
    db.saleValueLine.findFirst({ where: { item: DAY_END_ITEM, voucher: { channel: "WHOLESALE", status: "ACTIVE" } }, orderBy: { id: "desc" }, select: { groupId: true } }),
    id ? db.voucher.findUnique({ where: { id }, include: { valueLines: true, payments: true } }) : null,
    db.voucher.findMany({
      where: { type: "SALE", status: "ACTIVE", channel: "WHOLESALE", note: { startsWith: WHOLESALE_DAY_END_NOTE } },
      orderBy: [{ date: "desc" }, { id: "desc" }],
      take: 10,
      select: { id: true, number: true, date: true, amount: true, valueLines: { select: { sales: true, cost: true, costEntered: true } } },
    }),
    // individual wholesale invoices (with a party) in the last weeks, to warn before counting a day twice
    db.voucher.groupBy({ by: ["date"], where: { type: "SALE", status: "ACTIVE", channel: "WHOLESALE", partyId: { not: null }, date: { gte: new Date(since + "T00:00:00Z") } }, _count: { _all: true }, _sum: { amount: true } }),
  ]);
  if (id && (!edit || edit.type !== "SALE" || dayEndKind(edit.note) !== "WHOLESALE" || edit.status !== "ACTIVE" || edit.valueLines.length !== 1)) notFound();
  if (!groups.length) return <Empty>No inventory groups yet. <Link className="text-navy underline" href="/stock/groups">Add your groups</Link> before recording sales.</Empty>;
  const line = edit?.valueLines[0];
  const allGroups = line && !groups.some((g) => g.id === line.groupId) ? [...groups, ...(await db.productGroup.findMany({ where: { id: line.groupId }, select: { id: true, name: true } }))] : groups;
  return (
    <>
      <PageHead
        title={edit ? `Edit wholesale day-end ${edit.number}` : "Wholesale day-end total"}
        sub="The whole day's wholesale sales in one entry. Cost / margin is optional: without it the day is marked Cost pending, never counted as 100% profit."
        actions={!edit && <LinkButton href="/sales/new?type=wholesale">Enter a party&apos;s invoice instead</LinkButton>}
      />
      <WholesaleDayEndForm
        groups={allGroups}
        accounts={accounts}
        today={today}
        lastGroupId={last?.groupId ?? null}
        sameDay={invoices.map((x) => ({ date: fromDate(x.date), count: x._count._all, total: fmtMoney(x._sum.amount ?? 0) }))}
        initial={
          edit && line
            ? { id: edit.id, date: fromDate(edit.date), groupId: line.groupId, sales: D(line.sales).toString(), cost: line.costEntered ? Number(line.cost) : null, notes: wholesaleNotes(edit.note), payments: edit.payments.map((p) => ({ accountId: p.accountId, amount: D(p.amount).toString() })) }
            : undefined
        }
      />
      {!edit && recent.length > 0 && (
        <section className="mt-8">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="font-semibold">Recent wholesale day-end totals</h2>
            <ExportPdfButton href={`/api/pdf?doc=dayend&channel=WHOLESALE&month=${today.slice(0, 7)}`} label="This month PDF" />
          </div>
          <ul className="divide-y divide-line rounded-xl border border-line bg-white text-sm">
            {recent.map((v) => {
              const l = v.valueLines[0];
              const margin = l && l.costEntered ? D(l.sales).minus(D(l.cost)) : null;
              return (
                <li key={v.id} className="flex items-center gap-3 px-3 py-2.5">
                  <Link href={`/sales/${v.id}`} className="min-w-0 flex-1">
                    <span className="block font-medium">{fmtDate(v.date)}</span>
                    <span className="block text-[12px] text-mute">{v.number}</span>
                  </Link>
                  <span className="text-right">
                    <span className="num block font-semibold">{fmtMoney(v.amount)}</span>
                    <span className={`block text-[12px] ${margin ? "text-good" : "font-medium text-amber-700"}`}>{margin ? `Margin ${fmtMoney(margin)}` : "Cost pending"}</span>
                  </span>
                  <Link href={`/sales/wholesale-day-end?id=${v.id}`} className="edit-only text-[13px] font-semibold text-navy">Edit</Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}
