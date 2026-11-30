import { notFound } from "next/navigation";
import Link from "next/link";
import { balanceDrCr, balanceWords, partyBalances, partyStatement, LEDGER_KINDS, type LedgerKind } from "@/lib/ledger";
import { ROLE_LABEL } from "@/lib/parties";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { PageHead, LinkButton, Table, th, thR, Notice, Tag, inputCls, btnPrimary, Stat, Stats, MList, MRow } from "@/components/ui";
import { fmtMoney } from "@/lib/num";
import { fmtDate, isDateStr } from "@/lib/dates";
import { PrintButton } from "@/components/print-button";
import { ExportPdfButton } from "@/components/export-pdf-button";
import { ReceivePay } from "@/components/party-bits";
import { UndoMergeButton } from "@/components/party-merge-forms";

const KIND_TONE: Record<LedgerKind, "sale" | "purchase" | "good" | "bad"> = { SALE: "sale", PURCHASE: "purchase", RECEIPT: "good", PAYMENT: "bad" };

export default async function PartyPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const id = Number((await params).id);
  const sp = await searchParams;
  const kind = (sp.kind && sp.kind in LEDGER_KINDS ? sp.kind : "") as LedgerKind | "";
  const from = isDateStr(sp.from ?? "") ? sp.from : undefined;
  const to = isDateStr(sp.to ?? "") ? sp.to : undefined;
  const [s, bal, user] = await Promise.all([partyStatement(id, undefined, { from, to, kind }).catch(() => null), partyBalances(undefined, { ids: [id] }), getUser()]);
  if (!s || !bal[0]) notFound();
  const b = bal[0];
  const p = s.party;
  const owner = user?.role === "OWNER";
  const [mergedInto, merges] = await Promise.all([
    p.mergedIntoId ? db.party.findUnique({ where: { id: p.mergedIntoId }, select: { id: true, name: true } }) : null,
    owner ? db.partyMerge.findMany({ where: { OR: [{ intoPartyId: id }, { fromPartyId: id }], undoneAt: null }, orderBy: { at: "desc" } }) : [],
  ]);
  const mergedNames = new Map((await db.party.findMany({ where: { id: { in: merges.map((m) => m.fromPartyId) } }, select: { id: true, name: true } })).map((x) => [x.id, x.name]));
  const filt = { ...(kind ? { kind } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) };
  const link = (extra: Record<string, string>) => `/parties/${id}?` + new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}), ...extra }).toString() + "#statement";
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
          <div className="font-medium">{s.opening.isZero() ? "None" : s.opening.gt(0) ? `Receivable ${fmtMoney(s.opening)} (they owed us)` : `Payable ${fmtMoney(s.opening.neg())} (we owed them)`}</div>
          {p.notes && <div className="mt-2 whitespace-pre-line text-mute">{p.notes}</div>}
        </div>
      </div>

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
      <form className="no-print mb-3 flex flex-wrap items-end gap-2" action={`/parties/${id}#statement`}>
        {kind && <input type="hidden" name="kind" value={kind} />}
        <label className="flex flex-col text-[12.5px] font-medium text-mute">From<input type="date" name="from" defaultValue={from} className={`${inputCls} mt-1 w-40!`} /></label>
        <label className="flex flex-col text-[12.5px] font-medium text-mute">To<input type="date" name="to" defaultValue={to} className={`${inputCls} mt-1 w-40!`} /></label>
        <button className={`${btnPrimary} min-h-11`}>Show</button>
        {(from || to) && <Link className="min-h-11 px-2 py-3 text-sm text-navy" href={`/parties/${id}${kind ? `?kind=${kind}` : ""}#statement`}>All dates</Link>}
      </form>

      <Table
        mobile={
          <MList>
            <MRow title={from ? "Balance brought forward" : "Opening balance"} sub={from ? fmtDate(from) : undefined} amount={balanceDrCr(s.broughtForward, fmtMoney)} />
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
            <MRow title={<b>{s.filtered ? "Total shown" : "Total"}</b>} sub={`Debit ${fmtMoney(s.totalDebit)} · Credit ${fmtMoney(s.totalCredit)}`} amount={balanceDrCr(s.endBalance, fmtMoney)} />
          </MList>
        }
        head={<tr><th className={th}>Date</th><th className={th}>Transaction no.</th><th className={th}>Type</th><th className={th}>Description</th><th className={thR}>Debit</th><th className={thR}>Credit</th><th className={thR}>Running balance</th></tr>}
        foot={<tr><td colSpan={4}>{s.filtered ? "Total shown" : "Total"}</td><td className="num text-right">{fmtMoney(s.totalDebit)}</td><td className="num text-right">{fmtMoney(s.totalCredit)}</td><td className="num text-right">{balanceDrCr(s.endBalance, fmtMoney)}</td></tr>}
      >
        <tr>
          <td className="num" data-label="Date">{from ? fmtDate(from) : ""}</td>
          <td colSpan={4} className="text-mute">{from ? "Balance brought forward" : "Opening balance"}</td>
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
        {s.rows.length === 0 && <tr><td colSpan={7} className="py-6 text-center text-mute">No transactions for these filters.</td></tr>}
      </Table>
      <p className="mt-2 text-xs text-mute">
        Debit (Out): goods sold to them or money paid to them. Credit (In): money received from them or goods bought from them. Dr = to receive, Cr = to pay. Balance now: {balanceWords(s.closing, fmtMoney)}.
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
