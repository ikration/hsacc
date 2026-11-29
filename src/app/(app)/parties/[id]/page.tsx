import { notFound } from "next/navigation";
import Link from "next/link";
import { balanceWords, partyStatement } from "@/lib/ledger";
import { PageHead, LinkButton, Table, th, thR, Stat, statsRow } from "@/components/ui";
import { fmtMoney } from "@/lib/num";
import { fmtDate } from "@/lib/dates";
import { PrintButton } from "@/components/print-button";
import { ExportPdfButton } from "@/components/export-pdf-button";

export default async function PartyPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  const s = await partyStatement(id).catch(() => null);
  if (!s) notFound();
  const sup = s.party.type === "SUPPLIER";
  const bal = (b: ReturnType<typeof s.closing.plus>) => balanceWords(b, fmtMoney);
  const live = s.rows.filter((r) => !r.cancelled);
  const tin = live.reduce((a, r) => a.plus(r.in), s.opening.mul(0)), tout = live.reduce((a, r) => a.plus(r.out), s.opening.mul(0));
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
      <div className={statsRow(3)}>
        <Stat label="Opening" value={bal(s.opening)} />
        <Stat label="Balance now" value={bal(s.closing)} tone={s.closing.isZero() ? "good" : "tint"} />
      </div>
      <Table head={<tr><th className={th}>Date</th><th className={th}>Ref</th><th className={th}>Details</th><th className={thR}>In</th><th className={thR}>Out</th><th className={thR}>Balance</th></tr>}>
        <tr><td colSpan={5} className="text-mute">Opening balance</td><td className="num text-right">{bal(s.opening)}</td></tr>
        {s.rows.map((r, i) => (
          <tr key={i} className={r.cancelled ? "text-mute line-through" : ""}>
            <td className="num">{fmtDate(r.date)}</td>
            <td>{r.href ? <Link className="text-navy" href={r.href}>{r.ref}</Link> : r.ref}</td>
            <td>{r.text}</td>
            <td className="num text-right text-good">{r.in.isZero() ? "" : fmtMoney(r.in)}</td>
            <td className="num text-right text-bad">{r.out.isZero() ? "" : fmtMoney(r.out)}</td>
            <td className="num text-right">{bal(r.balance)}</td>
          </tr>
        ))}
        <tr className="font-semibold"><td colSpan={3}>Total</td><td className="num text-right">{fmtMoney(tin)}</td><td className="num text-right">{fmtMoney(tout)}</td><td className="num text-right">{bal(s.closing)}</td></tr>
      </Table>
      <p className="mt-2 text-xs text-mute">In: money or goods that came in to the shop (money received, goods bought). Out: money or goods that went out from the shop (goods sold, money paid). “To receive”: they owe us. “To pay”: we owe them.</p>
    </>
  );
}
