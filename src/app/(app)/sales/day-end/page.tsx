import Link from "next/link";
import { PageHead, Empty, LinkButton } from "@/components/ui";
import { DayEndForm } from "@/components/day-end-form";
import { ExportPdfButton } from "@/components/export-pdf-button";
import { groupOpts } from "@/lib/options";
import { db } from "@/lib/db";
import { todayStr } from "@/lib/dates";

/** Day-end retail total: one amount and a margin for the whole day's counter sales. */
export default async function DayEnd() {
  const [groups, accounts, last] = await Promise.all([
    groupOpts(),
    db.account.findMany({ where: { active: true }, select: { id: true, name: true, type: true }, orderBy: { id: "asc" } }),
    db.saleValueLine.findFirst({ where: { item: "Full day sales", voucher: { channel: "RETAIL", status: "ACTIVE" } }, orderBy: { id: "desc" }, select: { groupId: true } }),
  ]);
  if (!groups.length) return <Empty>No inventory groups yet. <Link className="text-navy underline" href="/stock/groups">Add your groups</Link> before recording sales.</Empty>;
  return (
    <>
      <PageHead
        title="Retail day-end total"
        sub="The whole day's counter sales in one entry: amount and margin. Quantity is 1."
        actions={<><ExportPdfButton href={`/api/pdf?doc=dayend&channel=RETAIL&month=${todayStr().slice(0, 7)}`} label="This month PDF" /><LinkButton href="/sales/new?type=retail">Split by group instead</LinkButton></>}
      />
      <DayEndForm groups={groups} accounts={accounts} today={todayStr()} lastGroupId={last?.groupId ?? null} />
    </>
  );
}
