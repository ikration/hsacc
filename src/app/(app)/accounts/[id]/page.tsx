import { notFound } from "next/navigation";
import Link from "next/link";
import { accountBook } from "@/lib/ledger";
import { PageHead, Table, th, thR, Stat, LinkButton } from "@/components/ui";
import { Filters } from "@/components/filters";
import { ExportPdfButton } from "@/components/export-pdf-button";
import { fmtMoney, D } from "@/lib/num";
import { fmtDate, todayStr, monthStart, isDateStr } from "@/lib/dates";

export default async function Book({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const from = isDateStr(sp.from) ? sp.from : monthStart(todayStr());
  const to = isDateStr(sp.to) ? sp.to : todayStr();
  const b = await accountBook(Number((await params).id), from, to).catch(() => null);
  if (!b) notFound();
  const tin = b.rows.reduce((a, r) => a.plus(r.inAmt), D(0));
  const tout = b.rows.reduce((a, r) => a.plus(r.outAmt), D(0));
  return (
    <>
      <PageHead title={`${b.account.name}: day book`} actions={<><ExportPdfButton href={`/api/pdf?doc=book&account=${b.account.id}&from=${from}&to=${to}`} /><LinkButton href={`/api/export?report=account&account=${b.account.id}&from=${from}&to=${to}`}>Excel</LinkButton></>} />
      <Filters from={from} to={to} />
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Opening" value={fmtMoney(b.opening)} />
        <Stat label="In" value={fmtMoney(tin)} tone="good" />
        <Stat label="Out" value={fmtMoney(tout)} tone="bad" />
        <Stat label="Closing" value={fmtMoney(b.closing)} tone="tint" />
      </div>
      <Table head={<tr><th className={th}>Date</th><th className={th}>Ref</th><th className={th}>Details</th><th className={thR}>In</th><th className={thR}>Out</th><th className={thR}>Balance</th></tr>}>
        {b.rows.map((r, i) => (
          <tr key={i}>
            <td className="num">{fmtDate(r.date)}</td>
            <td><Link className="text-navy" href={r.href}>{r.ref}</Link></td>
            <td>{r.text}</td>
            <td className="num text-right text-good">{r.inAmt.isZero() ? "" : fmtMoney(r.inAmt)}</td>
            <td className="num text-right text-bad">{r.outAmt.isZero() ? "" : fmtMoney(r.outAmt)}</td>
            <td className="num text-right">{fmtMoney(r.balance)}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}
