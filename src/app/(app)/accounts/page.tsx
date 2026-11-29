import Link from "next/link";
import { accountBalances } from "@/lib/ledger";
import { PageHead, LinkButton, Stat, Empty } from "@/components/ui";
import { fmtMoney, D } from "@/lib/num";
import { ExportPdfButton } from "@/components/export-pdf-button";

export default async function Accounts() {
  const bals = await accountBalances();
  const total = bals.reduce((a, b) => a.plus(b.balance), D(0));
  return (
    <>
      <PageHead title="Cash & Bank" sub={`Total ${fmtMoney(total)}`} actions={<><ExportPdfButton href="/api/pdf?doc=accounts" /><LinkButton href="/accounts/transfer/new" kind="brand">Transfer</LinkButton></>} />
      {bals.length === 0 && <Empty>No records available yet. <Link className="text-navy underline" href="/settings">Add your first cash or bank account</Link>.</Empty>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {bals.filter((b) => b.account.active || !b.balance.isZero()).map((b) => (
          <Stat key={b.account.id} label={`${b.account.name} (${b.account.type === "CASH" ? "cash" : b.account.type === "UPI" ? "UPI" : "bank"})`} value={fmtMoney(b.balance)} href={`/accounts/${b.account.id}`} sub="Open day book →" tone="tint" />
        ))}
      </div>
      <p className="mt-4 text-sm text-mute">Add or rename accounts in <Link className="text-navy underline" href="/settings">Settings</Link>. A transfer moves money between accounts and is never counted as income or expense.</p>
    </>
  );
}
