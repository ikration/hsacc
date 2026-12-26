import ExcelJS from "exceljs";
import { getUser } from "@/lib/auth";
import { parsePayShow } from "@/lib/pay-record";
import { parsePayWay } from "@/lib/wholesale-pay";
import { buildReport, parseProfitView } from "@/lib/reports";
import { parseCostFilter } from "@/lib/sale-profit";
import { isDateStr, todayStr, monthStart } from "@/lib/dates";
import { Decimal } from "@/lib/num";
import { LEDGER_KINDS, type LedgerKind } from "@/lib/ledger";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!(await getUser())) return new Response("Not logged in", { status: 401 });
  const u = new URL(req.url).searchParams;
  const from = isDateStr(u.get("from")) ? u.get("from")! : monthStart(todayStr());
  const to = isDateStr(u.get("to")) ? u.get("to")! : todayStr();
  let rep;
  try {
    rep = await buildReport(u.get("report") ?? "", { from, to, party: Number(u.get("party")) || undefined, account: Number(u.get("account")) || undefined, group: Number(u.get("group")) || undefined, item: Number(u.get("item")) || undefined, channel: u.get("channel") === "RETAIL" || u.get("channel") === "WHOLESALE" ? (u.get("channel") as "RETAIL") : undefined, period: (["day", "month", "year"].includes(u.get("period") ?? "") ? u.get("period") : "total") as "total", q: u.get("q") ?? undefined, kind: (u.get("kind") ?? "") in LEDGER_KINDS ? (u.get("kind") as LedgerKind) : "", stFrom: isDateStr(u.get("from")) ? u.get("from")! : undefined, stTo: isDateStr(u.get("to")) ? u.get("to")! : undefined, by: parseProfitView(u.get("by")), itemQ: u.get("itemq")?.trim().slice(0, 60) || undefined, cost: parseCostFilter(u.get("cost")), pays: parsePayShow(u.get("pays")), pay: parsePayWay(u.get("pay")), month: u.get("month") ?? undefined, months: Number(u.get("months")) || undefined });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Report not found", { status: 400 });
  }
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Report");
  ws.addRow([rep.title]).font = { bold: true, size: 14 };
  ws.addRow([]);
  if (rep.summary?.length) {
    for (const x of rep.summary) ws.addRow([x.label, x.value]);
    ws.addRow([]);
  }
  if (rep.note) {
    ws.addRow([rep.note]).font = { italic: true };
    ws.addRow([]);
  }
  const head = ws.addRow(rep.columns.map((c) => c.label));
  head.font = { bold: true };
  const val = (v: unknown) => (v instanceof Decimal ? v.toNumber() : v ?? "");
  for (const r of [...rep.rows, ...(rep.total ? [rep.total] : [])]) ws.addRow(rep.columns.map((c) => val(r[c.key])));
  if (rep.total) ws.lastRow!.font = { bold: true };
  rep.columns.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    col.width = c.kind === "money" ? 15 : c.kind === "text" || !c.kind ? 26 : 12;
    if (c.kind === "money") col.numFmt = "#,##,##0.00";
    if (c.kind === "pct") col.numFmt = "0.0";
  });
  const buf = await wb.xlsx.writeBuffer();
  const name = rep.title.replace(/[^\w\- ]+/g, "").replace(/\s+/g, "_");
  return new Response(buf, {
    headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${name}.xlsx"` },
  });
}
