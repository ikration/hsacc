import { notFound } from "next/navigation";
import Link from "next/link";
import { balanceDrCr, balanceWords, partyBalances, partyStatement, LEDGER_KINDS, type LedgerKind } from "@/lib/ledger";
import { ROLE_LABEL } from "@/lib/parties";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { PageHead, LinkButton, Table, th, thR, Notice, Tag, inputCls, btnPrimary, Stat, Stats, MList, MRow } from "@/components/ui";
import { fmtMoney, sum } from "@/lib/num";
import { fmtDate, isDateStr, todayStr } from "@/lib/dates";
import { PERIODS, PERIOD_LABELS, periodRange, periodText, presetOf, type PeriodPreset } from "@/lib/period";
import { PrintButton } from "@/components/print-button";
import { ExportPdfButton } from "@/components/export-pdf-button";
import { ReceivePay } from "@/components/party-bits";
import { UndoMergeButton } from "@/components/party-merge-forms";
import { MatchButton } from "@/components/invoice-picker";
import { openInvoices, unsettledReceipts } from "@/lib/settlements";
import { payRecords, payWords, PAY_RATINGS, RATING_TONE } from "@/lib/pay-record";
import { canEdit } from "@/lib/roles";

const KIND_TONE: Record<LedgerKind, "sale" | "purchase" | "good" | "bad"> = { SALE: "sale", PURCHASE: "purchase", RECEIPT: "good", PAYMENT: "bad" };

export default async function PartyPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const id = Number((await params).id);
  const sp = await searchParams;
  const kind = (sp.kind && sp.kind in LEDGER_KINDS ? sp.kind : "") as LedgerKind | "";
  // Period: This month unless another one (or dates) was chosen; "All time" shows the whole history
  const typedFrom = isDateStr(sp.from ?? "") ? sp.from : undefined;
  const typedTo = isDateStr(sp.to ?? "") ? sp.to : undefined;
  const today = todayStr();
  const preset: PeriodPreset = PERIODS.includes(sp.period as PeriodPreset) ? (sp.period as PeriodPreset) : typedFrom || typedTo ? presetOf(today, typedFrom, typedTo) : "month";
  const { from, to } = periodRange(preset, today, { from: typedFrom, to: typedTo });
  const [s, bal, user] = await Promise.all([partyStatement(id, undefined, { from, to, kind }).catch(() => null), partyBalances(undefined, { ids: [id] }), getUser()]);
  if (!s || !bal[0]) notFound();
  const b = bal[0];
  const p = s.party;
  const owner = user?.role === "OWNER";
  const [invoices, unsettled, [record]] = await Promise.all([openInvoices(db, id), unsettledReceipts(db, id), payRecords({ partyId: id })]);
  const invDue = sum(invoices.map((i) => i.due)), onAccount = sum(unsettled.map((r) => r.left));
  const editor = canEdit(user?.role);
  const [mergedInto, merges] = await Promise.all([
    p.mergedIntoId ? db.party.findUnique({ where: { id: p.mergedIntoId }, select: { id: true, name: true } }) : null,
    owner ? db.partyMerge.findMany({ where: { OR: [{ intoPartyId: id }, { fromPartyId: id }], undoneAt: null }, orderBy: { at: "desc" } }) : [],
  ]);
  const mergedNames = new Map((await db.party.findMany({ where: { id: { in: merges.map((m) => m.fromPartyId) } }, select: { id: true, name: true } })).map((x) => [x.id, x.name]));
  const filt = { ...(kind ? { kind } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) };
  const dates = { period: preset, ...(from ? { from } : {}), ...(to ? { to } : {}) };
  const link = (extra: Record<string, string>) => `/parties/${id}?` + new URLSearchParams({ ...dates, ...extra }).toString() + "#statement";
  const periodLink = (p: PeriodPreset) => `/parties/${id}?` + new URLSearchParams({ period: p, ...(kind ? { kind } : {}), ...(p === "custom" ? { ...(from ? { from } : {}), ...(to ? { to } : {}) } : {}) }).toString() + "#statement";
  const t = b.totals;
  const contact = [p.contactPerson, p.phone && `Mobile ${p.phone}`, p.whatsapp && p.whatsapp !== p.phone && `WhatsApp ${p.whatsapp}`, p.email, [p.address, p.town].filter(Boolean).join(", ")].filter(Boolean);
  return (
    <>
      <PageHead
        title={p.name}
        sub={<>{[ROLE_LABEL[p.type], p.category].filter(Boolean).join(" · ")}{!p.active && <> <Tag tone="mute">Inactive</Tag></>}</>}
        actions={
          p.mergedIntoId ? undefined : (
            <>
              <LinkButton href={`/sales/new?type=wholesale&party=${id}`}>+ Sale</LinkButton>
              <LinkButton href={`/purchases/new?party=${id}`}>+ Purchase</LinkButton>
              <LinkButton href={`/money/new?type=RECEIPT&party=${id}`}>+ Receipt</LinkButton>
              <LinkButton href={`/money/new?type=PAYMENT&party=${id}`}>+ Payment</LinkButton>
              <LinkButton href={`/parties/${id}/edit`}>Edit</LinkButton>
            </>
          )
        }
      />
      {sp.merged === "1" && <Notice>Merged. Every entry of the other record now shows here, and the balances below include them.</Notice>}
      {mergedInto && (
        <Notice tone="info">
          This record was merged into <Link className="font-semibold underline" href={`/parties/${mergedInto.id}`}>{mergedInto.name}</Link>. Its entries are shown there.
        </Notice>
      )}

      <ReceivePay receive={b.receive} pay={b.pay} net={b.balance} />

      <Stats cols={4}>
        <Stat bare label="Total sales" value={fmtMoney(t.sales)} tone="sale" href={link({ kind: "SALE" })} />
        <Stat bare label="Total purchases" value={fmtMoney(t.purchases)} tone="purchase" href={link({ kind: "PURCHASE" })} />
        <Stat bare label="Total received" value={fmtMoney(t.receipts.plus(t.paidAtSale))} tone="good" sub={t.paidAtSale.gt(0) ? `incl. ${fmtMoney(t.paidAtSale)} at sale` : "Receipts"} href={link({ kind: "RECEIPT" })} />
        <Stat bare label="Total paid" value={fmtMoney(t.payments.plus(t.paidAtPurchase))} tone="bad" sub={t.paidAtPurchase.gt(0) ? `incl. ${fmtMoney(t.paidAtPurchase)} with purchases` : "Payments"} href={link({ kind: "PAYMENT" })} />
      </Stats>

      <div className="mb-6 grid gap-3 text-sm md:grid-cols-2">
        <div className="rounded-xl border border-line bg-white px-4 py-3">
          <div className="mb-1 text-[12.5px] text-mute">Contact</div>
          {contact.length ? contact.map((c, i) => <div key={i}>{c}</div>) : <div className="text-mute">No contact details. <Link className="text-navy underline" href={`/parties/${id}/edit`}>Add</Link></div>}
        </div>
        <div className="rounded-xl border border-line bg-white px-4 py-3">
          <div className="mb-1 text-[12.5px] text-mute">Opening balance</div>
          <div className="font-medium">{s.opening.isZero() ? "None" : s.opening.gt(0) ? `Receivable (In) ${fmtMoney(s.opening)}` : `Payable (Out) ${fmtMoney(s.opening.neg())}`}</div>
          {p.notes && <div className="mt-2 whitespace-pre-line text-mute">{p.notes}</div>}
        </div>
      </div>

      {record && (
        <div className="mb-6 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-line bg-white px-4 py-3 text-sm">
          <span className="text-mute">Credit payment history</span>
          <Tag tone={RATING_TONE[record.rating]}>{PAY_RATINGS[record.rating]}</Tag>
          <span>{payWords(record)}</span>
          {record.overdue.gt(0) && <span className="font-medium text-bad">Overdue {fmtMoney(record.overdue)}, oldest {record.overdueDays} days</span>}
          <Link className="no-print text-navy" href="/reports?tab=payrecord">All credit parties</Link>
        </div>
      )}

      {(invoices.length > 0 || onAccount.gt(0)) && (
        <section className="no-print mb-6">
          <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
            <h2 className="text-[17px] font-semibold">Unpaid invoices</h2>
            <div className="text-[13px] text-mute">
              Due on invoices <b className="num text-ink">{fmtMoney(invDue)}</b>
              {onAccount.gt(0) && <> · Received on account, no invoice <b className="num text-ink">{fmtMoney(onAccount)}</b></>}
            </div>
          </div>
          {invoices.length > 0 ? (
            <div className="max-h-96 overflow-y-auto">
            <Table head={<tr><th className={th}>Invoice</th><th className={th}>Date</th><th className={thR}>Total</th><th className={thR}>Received</th><th className={thR}>Due</th>{editor && <th className={th}><span className="sr-only">Receive</span></th>}</tr>}>
              {invoices.map((i) => (
                <tr key={i.id}>
                  <td><Link className="font-medium text-navy" href={`/sales/${i.id}`}>{i.number}</Link></td>
                  <td className="num whitespace-nowrap">{fmtDate(i.date)}</td>
                  <td className="num text-right">{fmtMoney(i.amount)}</td>
                  <td className="num text-right">{i.atSale.plus(i.settled).plus(i.closed).isZero() ? "" : fmtMoney(i.atSale.plus(i.settled).plus(i.closed))}</td>
                  <td className="num text-right font-semibold">{fmtMoney(i.due)}</td>
                  {editor && <td className="text-right"><Link className="text-navy" href={`/money/new?type=RECEIPT&party=${id}&invoice=${i.id}`}>Receive</Link></td>}
                </tr>
              ))}
            </Table>
            </div>
          ) : (
            <p className="text-sm text-mute">Every invoice is paid.</p>
          )}
          {editor && invoices.length > 0 && (onAccount.gt(0) || owner) && (
            <div className="mt-3 flex flex-wrap items-start gap-2">
              {onAccount.gt(0) && <MatchButton partyId={id} label="Match money on account, oldest invoice first" />}
              {owner && <LinkButton href={`/receipts/close?party=${id}`}>Close old invoices as received</LinkButton>}
            </div>
          )}
        </section>
      )}

      <div id="statement" className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <h2 className="text-[17px] font-semibold">Statement</h2>
        <div className="no-print flex flex-wrap gap-2">
          <LinkButton href={`/api/export?` + new URLSearchParams({ report: "statement", party: String(id), ...filt }).toString()}>Excel</LinkButton>
          <ExportPdfButton href={`/api/pdf?` + new URLSearchParams({ doc: "statement", party: String(id), ...filt }).toString()} label="Statement PDF" />
          <PrintButton />
        </div>
      </div>
      <nav className="no-print mb-2 flex gap-1 overflow-x-auto text-[13px]" aria-label="Type">
        {([["", "All transactions"], ["SALE", "Sales"], ["PURCHASE", "Purchases"], ["RECEIPT", "Receipts"], ["PAYMENT", "Payments"]] as const).map(([k, l]) => (
          <Link key={k} href={link(k ? { kind: k } : {})} scroll={false} className={`whitespace-nowrap rounded-full border px-3 py-1.5 font-medium ${kind === k ? "border-navy bg-tint text-navy" : "border-line bg-white text-mute hover:text-ink"}`}>
            {l}
          </Link>
        ))}
      </nav>
      <nav className="no-print mb-2 flex flex-wrap gap-1 text-[13px]" aria-label="Period">
        {PERIODS.map((p) => (
          <Link key={p} href={periodLink(p)} scroll={false} className={`whitespace-nowrap rounded-full border px-3 py-1.5 font-medium ${preset === p ? "border-navy bg-navy text-white" : "border-line bg-white text-mute hover:text-ink"}`}>
            {PERIOD_LABELS[p]}
          </Link>
        ))}
      </nav>
      <form className="no-print mb-3 flex flex-wrap items-end gap-2" action={`/parties/${id}#statement`}>
        {kind && <input type="hidden" name="kind" value={kind} />}
        <input type="hidden" name="period" value="custom" />
        <label className="flex flex-col text-[12.5px] font-medium text-mute">From date<input type="date" name="from" defaultValue={from} className={`${inputCls} mt-1 w-40!`} /></label>
        <label className="flex flex-col text-[12.5px] font-medium text-mute">To date<input type="date" name="to" defaultValue={to} className={`${inputCls} mt-1 w-40!`} /></label>
        <button className={`${btnPrimary} min-h-11`}>Apply filter</button>
      </form>
      <div className="mb-3 rounded-[10px] bg-tint px-3.5 py-2 text-sm font-semibold text-navy">
        Statement period: {periodText(from, to)} · Opening {balanceDrCr(s.broughtForward, fmtMoney)} · Closing {balanceDrCr(s.endBalance, fmtMoney)}
      </div>

      <Table
        mobile={
          <MList>
            <MRow title={from ? "Opening balance (brought forward)" : "Opening balance"} sub={from ? fmtDate(from) : undefined} amount={balanceDrCr(s.broughtForward, fmtMoney)} />
            {s.rows.map((r, i) => (
              <MRow
                key={i}
                href={r.href ?? undefined}
                off={r.cancelled}
                title={r.text}
                sub={`${fmtDate(r.date)} · ${r.ref} · ${LEDGER_KINDS[r.kind]}`}
                amount={
                  <>
                    {!r.debit.isZero() && <span className="block">Dr {fmtMoney(r.debit)}</span>}
                    {!r.credit.isZero() && <span className="block">Cr {fmtMoney(r.credit)}</span>}
                  </>
                }
                tag={<span className="num text-[11.5px] text-mute">Bal {balanceDrCr(r.balance, fmtMoney)}</span>}
              />
            ))}
            <MRow title={<b>Closing balance</b>} sub={`Debit (Out) ${fmtMoney(s.totalDebit)} · Credit (In) ${fmtMoney(s.totalCredit)}`} amount={balanceDrCr(s.endBalance, fmtMoney)} />
          </MList>
        }
        head={<tr><th className={th}>Date</th><th className={th}>Transaction no.</th><th className={th}>Type</th><th className={th}>Description</th><th className={thR}>Debit (Out)</th><th className={thR}>Credit (In)</th><th className={thR}>Running balance</th></tr>}
        foot={<tr><td colSpan={4}>Closing balance{to ? ` on ${fmtDate(to)}` : ""} · total for the period</td><td className="num text-right">{fmtMoney(s.totalDebit)}</td><td className="num text-right">{fmtMoney(s.totalCredit)}</td><td className="num text-right">{balanceDrCr(s.endBalance, fmtMoney)}</td></tr>}
      >
        <tr>
          <td className="num" data-label="Date">{from ? fmtDate(from) : ""}</td>
          <td colSpan={4} className="text-mute">{from ? "Opening balance (brought forward)" : "Opening balance"}</td>
          <td></td>
          <td className="num text-right" data-label="Balance">{balanceDrCr(s.broughtForward, fmtMoney)}</td>
        </tr>
        {s.rows.map((r, i) => (
          <tr key={i} className={r.cancelled ? "text-mute line-through" : ""}>
            <td className="num whitespace-nowrap" data-label="Date">{fmtDate(r.date)}</td>
            <td data-label="No.">{r.href ? <Link className="text-navy" href={r.href}>{r.ref}</Link> : r.ref}</td>
            <td data-label="Type"><Tag tone={KIND_TONE[r.kind]}>{LEDGER_KINDS[r.kind]}</Tag></td>
            <td data-label="Description">{r.cancelled ? "Cancelled · " : ""}{r.text}</td>
            <td className="num text-right" data-label="Debit">{r.debit.isZero() ? "" : fmtMoney(r.debit)}</td>
            <td className="num text-right" data-label="Credit">{r.credit.isZero() ? "" : fmtMoney(r.credit)}</td>
            <td className="num whitespace-nowrap text-right" data-label="Balance">{balanceDrCr(r.balance, fmtMoney)}</td>
          </tr>
        ))}
        {s.rows.length === 0 && <tr><td colSpan={7} className="py-6 text-center text-mute">No transactions in this period.</td></tr>}
      </Table>
      <p className="mt-2 text-xs text-mute">
        Debit (Out): goods sold to them or money paid to them. Credit (In): money received from them or goods bought from them. Dr = receivable (In), Cr = payable (Out). Balance now: {balanceWords(s.closing, fmtMoney)}.
        {kind && " With a type filter each row still shows its true running balance."}
      </p>

      {owner && merges.length > 0 && (
        <div className="mt-6">
          <h2 className="mb-2 font-semibold">Merged records</h2>
          <ul className="space-y-2 text-sm">
            {merges.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-white px-4 py-2.5">
                <span>
                  {m.intoPartyId === id ? <>“{mergedNames.get(m.fromPartyId) ?? "Party"}” merged in</> : <>Merged into another party</>} on {fmtDate(m.at.toISOString().slice(0, 10))} · {m.voucherIds.length + m.dayCreditIds.length} entries moved
                </span>
                <UndoMergeButton id={m.id} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
