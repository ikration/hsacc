import { notFound } from "next/navigation";
import Link from "next/link";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { partyBalances } from "@/lib/ledger";
import { partyOpts, accountOpts } from "@/lib/options";
import { MoneyForm, type MoneyInitial } from "@/components/money-form";
import { PageHead, Card, LinkButton, Notice } from "@/components/ui";
import { CancelForm } from "@/components/cancel-form";
import { History } from "@/components/history";
import { ExportPdfButton } from "@/components/export-pdf-button";
import { fmtMoney, D } from "@/lib/num";
import { fmtDateLong, fromDate } from "@/lib/dates";

const TITLE = { RECEIPT: "Receipt", PAYMENT: "Payment", EXPENSE: "Expense", TRANSFER: "Transfer" } as const;
const BASE = { RECEIPT: "/money", PAYMENT: "/money", EXPENSE: "/expenses", TRANSFER: "/accounts/transfer" } as const;

export async function MoneyFormPage({ initial, title, allowTypeSwitch }: { initial: MoneyInitial; title: string; allowTypeSwitch: boolean }) {
  const [customers, suppliers, accounts, categories, bals] = await Promise.all([
    partyOpts(initial.type === "PAYMENT" ? "SUPPLIER" : "CUSTOMER", initial.partyId),
    partyOpts(initial.type === "RECEIPT" ? "CUSTOMER" : "SUPPLIER", initial.partyId),
    accountOpts(),
    db.expenseCategory.findMany({ orderBy: { name: "asc" } }),
    partyBalances(),
  ]);
  // To receive, to pay and net for every party, shown before the amount is typed
  const balances = Object.fromEntries(bals.map((b) => [b.party.id, { receive: b.receive.toNumber(), pay: b.pay.toNumber(), net: b.balance.toNumber() }]));
  return (
    <>
      <PageHead title={title} />
      <MoneyForm initial={initial} customers={customers} suppliers={suppliers} accounts={accounts} categories={categories} balances={balances} allowTypeSwitch={allowTypeSwitch} />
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
  };
}

export async function MoneyDetail({ id, types, saved }: { id: number; types: string[]; saved?: boolean }) {
  const v = await db.voucher.findUnique({ where: { id }, include: { party: true, account: true, toAccount: true, expenseCategory: true } });
  if (!v || !types.includes(v.type)) notFound();
  const t = v.type as keyof typeof TITLE;
  const user = await getUser();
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
      <History entity="voucher" entityId={v.id} />
    </>
  );
}
