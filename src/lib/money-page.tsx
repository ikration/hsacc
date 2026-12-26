import { notFound } from "next/navigation";
import Link from "next/link";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { partyBalances } from "@/lib/ledger";
import { partyOpts, accountOpts } from "@/lib/options";
import { invoiceDues, openInvoices, settledFrom, type InvoiceDue } from "@/lib/settlements";
import { picksFrom, type PickInvoice } from "@/lib/settle-pick";
import { canEdit } from "@/lib/roles";
import { SettleForm } from "@/components/invoice-picker";
import { MoneyForm, type MoneyInitial } from "@/components/money-form";
import { PageHead, Card, LinkButton, Notice, Table, th, thR } from "@/components/ui";
import { CancelForm } from "@/components/cancel-form";
import { History } from "@/components/history";
import { ExportPdfButton } from "@/components/export-pdf-button";
import { fmtMoney, D, sum } from "@/lib/num";
import { fmtDate, fmtDateLong, fromDate } from "@/lib/dates";

const TITLE = { RECEIPT: "Receipt", PAYMENT: "Payment", EXPENSE: "Expense", TRANSFER: "Transfer" } as const;
const BASE = { RECEIPT: "/money", PAYMENT: "/money", EXPENSE: "/expenses", TRANSFER: "/accounts/transfer" } as const;

const pickRow = (i: InvoiceDue): PickInvoice => ({ id: i.id, number: i.number, date: i.date, amount: i.amount.toNumber(), due: i.due.toNumber() });

export async function MoneyFormPage({ initial, title, allowTypeSwitch }: { initial: MoneyInitial; title: string; allowTypeSwitch: boolean }) {
  const [customers, suppliers, accounts, categories, bals, dues] = await Promise.all([
    partyOpts(initial.type === "PAYMENT" ? "SUPPLIER" : "CUSTOMER", initial.partyId),
    partyOpts(initial.type === "RECEIPT" ? "CUSTOMER" : "SUPPLIER", initial.partyId),
    accountOpts(),
    db.expenseCategory.findMany({ orderBy: { name: "asc" } }),
    partyBalances(),
    initial.type === "RECEIPT" || allowTypeSwitch ? invoiceDues(db, { openOnly: true, exceptReceipt: initial.id }) : [],
  ]);
  const invoices: Record<number, PickInvoice[]> = {};
  for (const i of dues) if (i.partyId) (invoices[i.partyId] ??= []).push(pickRow(i));
  // "Receive payment" on an invoice: ticked, with its due as the amount
  const only = Object.keys(initial.picks ?? {}).map(Number);
  if (!initial.id && only.length) {
    const inv = dues.filter((i) => only.includes(i.id) && i.partyId === initial.partyId);
    initial = { ...initial, picks: picksFrom(inv.map((i) => ({ saleId: i.id, amount: i.due.toNumber() }))), amount: inv.length ? sum(inv.map((i) => i.due)).toString() : "" };
  }
  // To receive, to pay and net for every party, shown before the amount is typed
  const balances = Object.fromEntries(bals.map((b) => [b.party.id, { receive: b.receive.toNumber(), pay: b.pay.toNumber(), net: b.balance.toNumber() }]));
  return (
    <>
      <PageHead title={title} />
      <MoneyForm initial={initial} customers={customers} suppliers={suppliers} accounts={accounts} categories={categories} balances={balances} invoices={invoices} allowTypeSwitch={allowTypeSwitch} />
    </>
  );
}

export async function loadMoneyInitial(id: number, types: string[]): Promise<MoneyInitial> {
  const v = await db.voucher.findUnique({ where: { id } });
  if (!v || !types.includes(v.type)) notFound();
  return {
    id: v.id,
    type: v.type as MoneyInitial["type"],
    date: fromDate(v.date),
    partyId: v.partyId,
    accountId: v.accountId,
    toAccountId: v.toAccountId,
    expenseCategoryId: v.expenseCategoryId,
    amount: D(v.amount).toString(),
    note: v.note ?? "",
    ...(v.type === "RECEIPT" ? { picks: picksFrom(((await settledFrom(db, [v.id])).get(v.id) ?? []).map((a) => ({ saleId: a.saleId, amount: a.amount.toNumber() }))) } : {}),
  };
}

export async function MoneyDetail({ id, types, saved }: { id: number; types: string[]; saved?: boolean }) {
  const v = await db.voucher.findUnique({ where: { id }, include: { party: true, account: true, toAccount: true, expenseCategory: true } });
  if (!v || !types.includes(v.type)) notFound();
  const t = v.type as keyof typeof TITLE;
  const user = await getUser();
  // receipts: the invoices this money was for, and what is on account
  const live = v.status === "ACTIVE";
  const against = t === "RECEIPT" ? (await settledFrom(db, [v.id])).get(v.id) ?? [] : [];
  const onAccount = D(v.amount).minus(sum(against.map((a) => a.amount)));
  const open = t === "RECEIPT" && live && v.partyId && canEdit(user?.role) ? (await openInvoices(db, v.partyId, v.id)).map(pickRow) : [];
  return (
    <>
      {saved && <Notice>Saved {v.number}.</Notice>}
      <PageHead
        title={`${TITLE[t]} ${v.number}`}
        sub={fmtDateLong(fromDate(v.date))}
        actions={<><ExportPdfButton href={`/api/pdf?doc=voucher&id=${v.id}`} label="Export voucher PDF" />{v.status === "ACTIVE" && <><LinkButton href={`${BASE[t]}/${v.id}/edit`}>Edit</LinkButton>{user?.role === "OWNER" && <CancelForm id={v.id} />}</>}</>}
      />
      {v.status === "CANCELLED" && <Notice tone="bad">Cancelled: {v.cancelReason}</Notice>}
      <div className="grid gap-3 sm:grid-cols-3">
        <Card><div className="text-[13px] text-mute">Amount</div><div className="num text-xl font-semibold">{fmtMoney(v.amount)}</div></Card>
        {v.party && <Card><div className="text-[13px] text-mute">{t === "RECEIPT" ? "From" : "To"}</div><Link href={`/parties/${v.party.id}`} className="font-semibold text-navy">{v.party.name}</Link></Card>}
        {v.expenseCategory && <Card><div className="text-[13px] text-mute">Category</div><div className="font-semibold">{v.expenseCategory.name}</div></Card>}
        <Card><div className="text-[13px] text-mute">{t === "TRANSFER" ? "From → to" : t === "RECEIPT" ? "Into" : "From"}</div><div className="font-semibold">{v.account?.name}{v.toAccount && ` → ${v.toAccount.name}`}</div></Card>
      </div>
      {v.note && <p className="mt-3 text-sm text-mute">{v.note}</p>}
      {t === "RECEIPT" && live && (
        <section className="mt-5">
          <h2 className="mb-2 font-semibold">Received against</h2>
          {against.length ? (
            <Table
              head={<tr><th className={th}>Invoice</th><th className={th}>Invoice date</th><th className={thR}>Amount</th></tr>}
              foot={onAccount.gt(0) && <tr><td colSpan={2}>On account, no invoice</td><td className="num text-right">{fmtMoney(onAccount)}</td></tr>}
            >
              {against.map((a) => (
                <tr key={a.saleId}>
                  <td><Link className="font-medium text-navy" href={`/sales/${a.saleId}`}>{a.number}</Link></td>
                  <td className="num">{fmtDate(a.date)}</td>
                  <td className="num text-right">{fmtMoney(a.amount)}</td>
                </tr>
              ))}
            </Table>
          ) : (
            <p className="text-sm text-mute">Not settled against an invoice. The whole amount is on the party&apos;s account.</p>
          )}
          {open.length > 0 && <SettleForm id={v.id} amount={D(v.amount).toNumber()} invoices={open} initial={picksFrom(against.map((a) => ({ saleId: a.saleId, amount: a.amount.toNumber() })))} />}
        </section>
      )}
      <History entity="voucher" entityId={v.id} />
    </>
  );
}
