import Link from "next/link";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { PageHead, LinkButton, Table, th, thR, Tag, Empty, inputCls, MList, MRow } from "@/components/ui";
import { Filters } from "@/components/filters";
import { fmtMoney, D } from "@/lib/num";
import { fmtDate, toDate, todayStr, monthStart, isDateStr } from "@/lib/dates";
import { partyOpts } from "@/lib/options";
import { againstText, settledFrom, withAgainst } from "@/lib/settlements";
import { ExportPdfButton } from "@/components/export-pdf-button";

export default async function MoneyList({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const from = isDateStr(sp.from) ? sp.from : monthStart(todayStr());
  const to = isDateStr(sp.to) ? sp.to : todayStr();
  const partyId = sp.party ? Number(sp.party) : undefined;
  const dir = sp.dir === "in" ? ["RECEIPT"] : sp.dir === "out" ? ["PAYMENT"] : ["RECEIPT", "PAYMENT"];
  const q = sp.q?.trim();
  const [rows, parties, user] = await Promise.all([
    db.voucher.findMany({
      where: {
        type: { in: dir as never },
        date: { gte: toDate(from), lte: toDate(to) },
        ...(partyId ? { partyId } : {}),
        ...(q ? { OR: [{ number: { contains: q, mode: "insensitive" } }, { note: { contains: q, mode: "insensitive" } }, { party: { name: { contains: q, mode: "insensitive" } } }] } : {}),
      },
      include: { party: true, account: true },
      orderBy: [{ date: "desc" }, { id: "desc" }],
      take: 500,
    }),
    partyOpts(sp.dir === "in" ? "CUSTOMER" : sp.dir === "out" ? "SUPPLIER" : "ANY"),
    getUser(),
  ]);
  const act = rows.filter((r) => r.status === "ACTIVE");
  const against = await settledFrom(db, rows.map((r) => r.id));
  const tin = act.filter((r) => r.type === "RECEIPT").reduce((a, r) => a.plus(D(r.amount)), D(0));
  const tout = act.filter((r) => r.type === "PAYMENT").reduce((a, r) => a.plus(D(r.amount)), D(0));
  return (
    <>
      <PageHead
        title={sp.dir === "in" ? "Receipts" : sp.dir === "out" ? "Payments" : "Payments & Receipts"}
        sub={
          sp.dir === "in" ? <>Total received <span className="text-good">{fmtMoney(tin)}</span></>
          : sp.dir === "out" ? <>Total paid <span className="text-bad">{fmtMoney(tout)}</span></>
          : <>Received <span className="text-good">{fmtMoney(tin)}</span> · Paid <span className="text-bad">{fmtMoney(tout)}</span></>
        }
        actions={<><ExportPdfButton href={"/api/pdf?" + new URLSearchParams({ doc: "money", from, to, ...(sp.dir === "in" || sp.dir === "out" ? { dir: sp.dir } : {}), ...(partyId ? { party: String(partyId) } : {}), ...(q ? { q } : {}) }).toString()} />{sp.dir === "in" && user?.role === "OWNER" && <LinkButton href="/receipts/close">Close old invoices</LinkButton>}{sp.dir !== "out" && <LinkButton href="/money/new?type=RECEIPT" kind={sp.dir === "in" ? "brand" : "ghost"}>+ Receipt</LinkButton>}{sp.dir !== "in" && <LinkButton href="/money/new?type=PAYMENT" kind="brand">+ Payment</LinkButton>}</>}
      />
      <Filters from={from} to={to} q={q} parties={parties} partyId={partyId} partyLabel={sp.dir === "in" ? "Customer" : sp.dir === "out" ? "Supplier" : "Party"}
        extra={sp.fixed ? <input type="hidden" name="dir" value={sp.dir} /> : <label className="flex flex-col text-[13px] text-mute">Direction<select name="dir" defaultValue={sp.dir ?? ""} className={`${inputCls} mt-1 w-36!`}><option value="">Both</option><option value="in">Received</option><option value="out">Paid</option></select></label>} />
      {rows.length === 0 ? <Empty>No records in this period. <Link className="text-navy underline" href={`/money/new?type=${sp.dir === "out" ? "PAYMENT" : "RECEIPT"}`}>Add your first record</Link>, or choose earlier dates.</Empty> : (
        <Table
          mobile={
            <MList>
              {rows.map((r) => (
                <MRow
                  key={r.id}
                  href={`/money/${r.id}`}
                  off={r.status === "CANCELLED"}
                  title={r.party?.name}
                  sub={[fmtDate(r.date), r.number, r.account?.name, withAgainst(against.get(r.id), r.note)].filter(Boolean).join(" · ")}
                  amount={`${r.type === "RECEIPT" ? "+" : "−"} ${fmtMoney(r.amount)}`}
                  tone={r.type === "RECEIPT" ? "good" : "bad"}
                />
              ))}
            </MList>
          }
          head={<tr><th className={th}>Date</th><th className={th}>No.</th><th className={th}>Party</th><th className={th}>Against invoice</th><th className={th}>Note</th><th className={th}>Account</th><th className={thR}>In</th><th className={thR}>Out</th><th className={`${th} no-print`}><span className="sr-only">PDF</span></th></tr>}>
          {rows.map((r) => (
            <tr key={r.id} className={r.status === "CANCELLED" ? "text-mute line-through" : ""}>
              <td className="num">{fmtDate(r.date)}</td>
              <td><Link className="font-medium text-navy" href={`/money/${r.id}`}>{r.number}</Link></td>
              <td>{r.party?.name}</td>
              <td className="max-w-[200px] truncate" title={againstText(against.get(r.id))}>{(against.get(r.id) ?? []).map((a, i) => <span key={a.saleId}>{i ? ", " : ""}<Link className="text-navy" href={`/sales/${a.saleId}`}>{a.number}</Link></span>)}</td>
              <td className="max-w-[220px] truncate">{r.note}{/advance/i.test(r.note ?? "") && <> <Tag tone="brand">Advance</Tag></>}</td>
              <td>{r.account?.name}</td>
              <td className="num text-right text-good">{r.type === "RECEIPT" ? fmtMoney(r.amount) : ""}</td>
              <td className="num text-right text-bad">{r.type === "PAYMENT" ? fmtMoney(r.amount) : ""}</td>
              <td className="no-print"><ExportPdfButton compact href={`/api/pdf?doc=voucher&id=${r.id}`} label={`Export ${r.number} as PDF`} /></td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}
