import { notFound } from "next/navigation";
import Link from "next/link";
import { partyStatement } from "@/lib/ledger";
import { PageHead, LinkButton, Table, th, thR, Stat } from "@/components/ui";
import { fmtMoney } from "@/lib/num";
import { fmtDate } from "@/lib/dates";
import { PrintButton } from "@/components/print-button";
import { ExportPdfButton } from "@/components/export-pdf-button";

export default async function PartyPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  const s = await partyStatement(id).catch(() => null);
  if (!s) notFound();
  const sup = s.party.type === "SUPPLIER";
  const bal = (b: ReturnType<typeof s.closing.plus>) => (b.isZero() ? "All clear" : b.gt(0) ? `${sup ? "Advance" : "Owes"} ${fmtMoney(b)}` : `We owe ${fmtMoney(b.neg())}`);
  return (
    <>
      <PageHead
        title={s.party.name}
        sub={[s.party.type === "CUSTOMER" ? "Customer" : s.party.type === "SUPPLIER" ? "Supplier" : "Customer & supplier", s.party.town, s.party.phone].filter(Boolean).join(" · ")}
        actions={<>
          <LinkButton href={`/money/new?type=RECEIPT&party=${id}`}>+ Receipt</LinkButton>
          <LinkButton href={`/money/new?type=PAYMENT&party=${id}`}>+ Payment</LinkButton>
          <LinkButton href={`/api/export?report=statement&party=${id}`}>Excel</LinkButton>
          <ExportPdfButton href={`/api/pdf?doc=statement&party=${id}`} label="Statement PDF" />
          <PrintButton />
          <LinkButton href={`/parties/${id}/edit`}>Edit</LinkButton>
        </>}
      />
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Stat label="Opening" value={bal(s.opening)} />
        <Stat label="Balance now" value={bal(s.closing)} tone={s.closing.isZero() ? "good" : "tint"} />
      </div>
      <Table head={<tr><th className={th}>Date</th><th className={th}>Ref</th><th className={th}>Details</th><th className={thR}>{sup ? "Paid / advance" : "Sold on credit"}</th><th className={thR}>{sup ? "Bought on credit" : "Received"}</th><th className={thR}>Balance</th></tr>}>
        <tr><td colSpan={5} className="text-mute">Opening balance</td><td className="num text-right">{fmtMoney(s.opening)}</td></tr>
        {s.rows.map((r, i) => (
          <tr key={i} className={r.cancelled ? "text-mute line-through" : ""}>
            <td className="num">{fmtDate(r.date)}</td>
            <td>{r.href ? <Link className="text-navy" href={r.href}>{r.ref}</Link> : r.ref}</td>
            <td>{r.text}</td>
            <td className="num text-right">{r.debit.isZero() ? "" : fmtMoney(r.debit)}</td>
            <td className="num text-right">{r.credit.isZero() ? "" : fmtMoney(r.credit)}</td>
            <td className="num text-right">{fmtMoney(r.balance)}</td>
          </tr>
        ))}
      </Table>
      <p className="mt-2 text-xs text-mute">Positive balance: they owe us (or, for a supplier, advance we have given). Negative: we owe them.</p>
    </>
  );
}
