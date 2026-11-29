import Link from "next/link";
import { db } from "@/lib/db";
import { PageHead, LinkButton, Table, th, thR, Empty, statsRow, MList, MRow, Stat } from "@/components/ui";
import { Filters } from "@/components/filters";
import { ExportPdfButton } from "@/components/export-pdf-button";
import { fmtMoney, D } from "@/lib/num";
import { fmtDate, toDate, todayStr, monthStart, isDateStr } from "@/lib/dates";

export default async function Expenses({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const from = isDateStr(sp.from) ? sp.from : monthStart(todayStr());
  const to = isDateStr(sp.to) ? sp.to : todayStr();
  const q = sp.q?.trim();
  const rows = await db.voucher.findMany({
    where: { type: "EXPENSE", date: { gte: toDate(from), lte: toDate(to) }, ...(q ? { OR: [{ note: { contains: q, mode: "insensitive" } }, { expenseCategory: { name: { contains: q, mode: "insensitive" } } }] } : {}) },
    include: { expenseCategory: true, account: true },
    orderBy: [{ date: "desc" }, { id: "desc" }],
  });
  const act = rows.filter((r) => r.status === "ACTIVE");
  const byCat = new Map<string, ReturnType<typeof D>>();
  for (const r of act) byCat.set(r.expenseCategory?.name ?? "-", (byCat.get(r.expenseCategory?.name ?? "-") ?? D(0)).plus(D(r.amount)));
  const total = act.reduce((a, r) => a.plus(D(r.amount)), D(0));
  return (
    <>
      <PageHead title="Expenses" sub={`Total ${fmtMoney(total)}`} actions={<><ExportPdfButton href={"/api/pdf?" + new URLSearchParams({ doc: "expenses", from, to, ...(q ? { q } : {}) }).toString()} /><LinkButton href="/expenses/new" kind="brand">+ Expense</LinkButton></>} />
      <Filters from={from} to={to} q={q} />
      {byCat.size > 0 && (
        <div className={statsRow(4)}>
          {[...byCat.entries()].sort((a, b) => b[1].cmp(a[1])).map(([c, v]) => <Stat key={c} label={c} value={fmtMoney(v)} />)}
        </div>
      )}
      {rows.length === 0 ? <Empty>No expenses in this period. <Link className="text-navy underline" href="/expenses/new">Add your first expense</Link>.</Empty> : (
        <Table
          mobile={
            <MList>
              {rows.map((r) => (
                <MRow key={r.id} href={`/expenses/${r.id}`} off={r.status === "CANCELLED"} title={r.expenseCategory?.name} sub={[fmtDate(r.date), r.number, r.account?.name, r.note].filter(Boolean).join(" · ")} amount={fmtMoney(r.amount)} tone="bad" />
              ))}
            </MList>
          }
          head={<tr><th className={th}>Date</th><th className={th}>No.</th><th className={th}>Category</th><th className={th}>Note</th><th className={th}>Paid from</th><th className={thR}>Amount</th><th className={`${th} no-print`}><span className="sr-only">PDF</span></th></tr>}>
          {rows.map((r) => (
            <tr key={r.id} className={r.status === "CANCELLED" ? "text-mute line-through" : ""}>
              <td className="num">{fmtDate(r.date)}</td>
              <td><Link className="font-medium text-navy" href={`/expenses/${r.id}`}>{r.number}</Link></td>
              <td>{r.expenseCategory?.name}</td>
              <td>{r.note}</td>
              <td>{r.account?.name}</td>
              <td className="num text-right">{fmtMoney(r.amount)}</td>
              <td className="no-print"><ExportPdfButton compact href={`/api/pdf?doc=voucher&id=${r.id}`} label={`Export ${r.number} as PDF`} /></td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}
