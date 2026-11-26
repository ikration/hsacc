import Link from "next/link";
import { buildReport, REPORTS, type Col } from "@/lib/reports";
import { PageHead, LinkButton, Table, Empty } from "@/components/ui";
import { Filters } from "@/components/filters";
import { PrintButton } from "@/components/print-button";
import { fmtMoney, fmtQty, Decimal } from "@/lib/num";
import { todayStr, monthStart, isDateStr, fmtDate } from "@/lib/dates";


function cell(c: Col, v: unknown) {
  if (v === null || v === undefined || v === "") return "";
  if (c.kind === "money") return fmtMoney(v as Decimal);
  if (c.kind === "qty") return fmtQty(v as Decimal);
  if (c.kind === "pct") return (v as Decimal).toFixed(1) + "%";
  if (c.kind === "date") return isDateStr(v) ? fmtDate(v) : String(v);
  return String(v);
}

export default async function Reports({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const tab = sp.tab && sp.tab in REPORTS ? sp.tab : "daily";
  const defFrom = tab === "monthly" ? todayStr().slice(0, 4) + "-01-01" : monthStart(todayStr());
  const from = isDateStr(sp.from) ? sp.from : defFrom;
  const to = isDateStr(sp.to) ? sp.to : todayStr();
  const rep = await buildReport(tab, { from, to });
  const right = (c: Col) => c.kind === "money" || c.kind === "qty" || c.kind === "pct";
  return (
    <>
      <PageHead title="Reports" actions={<><LinkButton href={`/api/export?report=${tab}&from=${from}&to=${to}`}>Excel</LinkButton><PrintButton /></>} />
      <div className="no-print mb-3 flex flex-wrap gap-1">
        {Object.entries(REPORTS).map(([k, label]) => (
          <Link key={k} href={`/reports?tab=${k}`} className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${k === tab ? "border-navy bg-navy text-white" : "border-line bg-white"}`}>{label}</Link>
        ))}
      </div>
      <Filters from={from} to={to} hideSearch extra={<input type="hidden" name="tab" value={tab} />} />
      <h2 className="mb-2 font-semibold">{rep.title}</h2>
      {rep.rows.length === 0 ? <Empty>Nothing in this period.</Empty> : (
        <Table
          head={<tr>{rep.columns.map((c) => <th key={c.key} className={`px-3 py-2 font-medium ${right(c) ? "text-right" : ""}`}>{c.label}</th>)}</tr>}
          foot={rep.total && <tr>{rep.columns.map((c) => <td key={c.key} className={`num ${right(c) ? "text-right" : ""}`}>{cell(c, rep.total![c.key])}</td>)}</tr>}
        >
          {rep.rows.map((r, i) => (
            <tr key={i}>{rep.columns.map((c) => <td key={c.key} className={right(c) || c.kind === "date" ? `num ${right(c) ? "text-right" : ""}` : "whitespace-nowrap"}>{c.kind === "date" && tab === "daily" ? <Link className="text-navy" href={`/closing/${r[c.key]}`}>{cell(c, r[c.key])}</Link> : cell(c, r[c.key])}</td>)}</tr>
          ))}
        </Table>
      )}
      {tab === "stock" && <p className="mt-2 text-sm text-mute">Stock is valued at weighted average purchase cost, as at the &quot;To&quot; date.</p>}
    </>
  );
}
