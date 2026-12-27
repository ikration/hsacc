import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { partyBalances } from "@/lib/ledger";
import { invoiceDues } from "@/lib/settlements";
import { todayStr } from "@/lib/dates";
import { Empty, LinkButton, PageHead, SubNav } from "@/components/ui";
import { CloseInvoices, type CloseGroup } from "@/components/close-invoices";

/** Old invoices whose money already came: tick them and close them as received, without a receipt. */
export default async function CloseInvoicesPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const head = <PageHead title="Close old invoices" sub="For bills already paid before invoice-wise settlement" actions={<LinkButton href="/reports?tab=invoices">Invoice-wise receipts</LinkButton>} />;
  if ((await getUser())?.role !== "OWNER") return <>{head}<Empty>Only the owner can close invoices as received.</Empty></>;
  const closed = sp.show === "closed";
  const partyId = Number(sp.party) || undefined;
  const [dues, balances] = await Promise.all([invoiceDues(db, { partyId }), partyBalances()]);
  const owes = new Map(balances.map((b) => [b.party.id, b.receive.toNumber()]));
  const by = new Map<number, CloseGroup>();
  for (const i of dues) {
    const amount = closed ? i.closed : i.due;
    if (!amount.gt(0)) continue;
    const id = i.partyId ?? 0;
    if (!by.has(id)) by.set(id, { partyId: id, name: i.party ?? "No party (day totals, walk-in)", owes: owes.get(id) ?? null, invoices: [] });
    by.get(id)!.invoices.push({ id: i.id, number: i.number, date: i.date, total: i.amount.toNumber(), amount: amount.toNumber(), closedOn: i.closedOn });
  }
  const groups = [...by.values()].sort((a, b) => Number(!a.partyId) - Number(!b.partyId) || a.name.localeCompare(b.name));
  const href = (show?: string) => "/receipts/close" + (show || partyId ? "?" + new URLSearchParams({ ...(show ? { show } : {}), ...(partyId ? { party: String(partyId) } : {}) }) : "");
  return (
    <>
      {head}
      <SubNav items={[{ href: href(), label: "Unpaid invoices" }, { href: href("closed"), label: "Closed as received" }]} active={href(closed ? "closed" : undefined)} />
      <CloseInvoices key={String(closed)} groups={groups} closed={closed} today={todayStr()} oneParty={!!partyId} />
    </>
  );
}
