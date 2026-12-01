import Link from "next/link";
import { db } from "@/lib/db";
import { PageHead, LinkButton, Table, th, thR, Tag, Empty, MList, MRow, SubNav, PURCHASE_TABS } from "@/components/ui";
import { fmtMoney, D } from "@/lib/num";
import { fmtDate, toDate, todayStr, monthStart, isDateStr } from "@/lib/dates";
import { partyOpts } from "@/lib/options";
import { Filters } from "@/components/filters";
import { ExportPdfButton } from "@/components/export-pdf-button";

export default async function Purchases({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const from = isDateStr(sp.from) ? sp.from : monthStart(todayStr());
  const to = isDateStr(sp.to) ? sp.to : todayStr();
  const partyId = sp.party ? Number(sp.party) : undefined;
  const q = sp.q?.trim();
  const [rows, suppliers] = await Promise.all([
    db.voucher.findMany({
      where: {
        type: "PURCHASE",
        date: { gte: toDate(from), lte: toDate(to) },
        ...(partyId ? { partyId } : {}),
        ...(q ? { OR: [{ number: { contains: q, mode: "insensitive" } }, { billNo: { contains: q, mode: "insensitive" } }, { note: { contains: q, mode: "insensitive" } }, { lines: { some: { product: { name: { contains: q, mode: "insensitive" } } } } }] } : {}),
      },
      include: { party: { select: { name: true } }, lines: { select: { qty: true, product: { select: { name: true, unit: true } } } } },
      orderBy: [{ date: "desc" }, { id: "desc" }],
      take: 500,
    }),
    partyOpts("SUPPLIER"),
  ]);
  const active = rows.filter((r) => r.status === "ACTIVE");
  const total = active.reduce((a, r) => a.plus(D(r.amount)), D(0));
  const paid = active.reduce((a, r) => a.plus(D(r.paidAmount)), D(0));
  return (
    <>
      <SubNav items={PURCHASE_TABS} active="/purchases" />
      <PageHead title="Purchases" sub={`${active.length} entries · ${fmtMoney(total)} · unpaid ${fmtMoney(total.minus(paid))}`} actions={<><ExportPdfButton href={"/api/pdf?" + new URLSearchParams({ doc: "purchases", from, to, ...(partyId ? { party: String(partyId) } : {}), ...(q ? { q } : {}) }).toString()} /><LinkButton href="/purchases/new" kind="brand">+ New purchase</LinkButton></>} />
      <Filters from={from} to={to} q={q} parties={suppliers} partyId={partyId} partyLabel="Supplier" />
      {rows.length === 0 ? (
        <Empty>No purchases in this period. <Link className="text-navy underline" href="/purchases/new">Add your first purchase</Link>.</Empty>
      ) : (
        <Table
          mobile={
            <MList>
              {rows.map((r) => {
                const due = D(r.amount).minus(D(r.paidAmount));
                return (
                  <MRow
                    key={r.id}
                    href={`/purchases/${r.id}`}
                    off={r.status === "CANCELLED"}
                    title={r.party?.name ?? r.lines.map((l) => l.product.name).join(", ")}
                    sub={`${fmtDate(r.date)} · ${r.number}${r.isReturn ? " · Return" : ""} · ${r.lines.map((l) => `${l.product.name} ${D(l.qty).toString()}`).join(", ")}`}
                    amount={fmtMoney(r.amount)}
                    tone="purchase"
                    tag={r.status === "CANCELLED" ? <Tag tone="mute">Cancelled</Tag> : due.gt(0) ? <Tag tone="brand">Due {fmtMoney(due)}</Tag> : undefined}
                  />
                );
              })}
            </MList>
          }
          head={<tr><th className={th}>Date</th><th className={th}>No.</th><th className={th}>Products</th><th className={th}>Supplier</th><th className={thR}>Total</th><th className={thR}>Paid</th><th className={th}>Status</th><th className={`${th} no-print`}><span className="sr-only">PDF</span></th></tr>}>
          {rows.map((r) => {
            const due = D(r.amount).minus(D(r.paidAmount));
            return (
              <tr key={r.id} className={r.status === "CANCELLED" ? "text-mute line-through" : ""}>
                <td className="num">{fmtDate(r.date)}</td>
                <td><Link className="font-medium text-navy underline-offset-2 hover:underline" href={`/purchases/${r.id}`}>{r.number}</Link>{r.isReturn && <> <Tag tone="bad">Return</Tag></>}</td>
                <td className="max-w-[280px] truncate">{r.lines.map((l) => `${l.product.name} ${D(l.qty).toString()}`).join(", ")}</td>
                <td>{r.party?.name ?? "–"}</td>
                <td className="num text-right">{fmtMoney(r.amount)}</td>
                <td className="num text-right">{fmtMoney(r.paidAmount)}</td>
                <td>{r.status === "CANCELLED" ? <Tag tone="mute">Cancelled</Tag> : due.gt(0) ? <Tag tone="brand">Due {fmtMoney(due)}</Tag> : <Tag>Paid</Tag>}</td>
                <td className="no-print"><ExportPdfButton compact href={`/api/pdf?doc=voucher&id=${r.id}`} label={`Export ${r.number} as PDF`} /></td>
              </tr>
            );
          })}
        </Table>
      )}
    </>
  );
}
