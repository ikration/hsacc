import Link from "next/link";
import { PageHead, Empty, segWrap, segBtn } from "@/components/ui";
import { SaleForm } from "@/components/sale-form";
import { ValueSaleForm } from "@/components/value-sale-form";
import { saleProductOpts, groupOpts, partyOpts, valueItemOpts, narrationOpts } from "@/lib/options";
import { db } from "@/lib/db";
import { todayStr } from "@/lib/dates";

export default async function NewSale({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const wholesale = sp.type === "wholesale";
  const items = sp.mode === "items";
  const type = wholesale ? "wholesale" : "retail";
  const partyId = Number(sp.party) || null;
  const keepParty = partyId ? `&party=${partyId}` : "";
  const [groups, customers, accounts] = await Promise.all([
    groupOpts(),
    partyOpts("CUSTOMER", partyId),
    db.account.findMany({ where: { active: true }, select: { id: true, name: true, type: true }, orderBy: { id: "asc" } }),
  ]);
  if (!groups.length) return <Empty>No inventory groups yet. <Link className="text-navy underline" href="/stock/groups">Add your groups</Link> (Bags, Khaad, Net…) before recording sales.</Empty>;
  const switcher = (
    <div className="flex flex-col items-start gap-2 sm:items-end">
      <nav className={segWrap} aria-label="Sale type">
        {(["retail", "wholesale"] as const).map((t) => (
          <Link key={t} href={`/sales/new?type=${t}${items ? "&mode=items" : ""}${keepParty}`} className={`${segBtn(type === t)} inline-flex items-center`}>{t === "retail" ? "Retail" : "Wholesale"}</Link>
        ))}
      </nav>
      <Link
        href={`/sales/new?type=${type}${items ? "" : "&mode=items"}${keepParty}`}
        role="switch"
        aria-checked={items}
        aria-label="Enter item-wise"
        className="inline-flex min-h-9 items-center gap-2.5 text-[13px] font-medium"
      >
        <span className={items ? "text-mute" : "text-ink"}>By value</span>
        <span className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors ${items ? "bg-navy" : "bg-[#d0d5dd]"}`}>
          <span className={`absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow-[0_1px_2px_rgba(16,24,40,.2)] transition-transform ${items ? "translate-x-5" : ""}`} />
        </span>
        <span className={items ? "text-ink" : "text-mute"}>Item-wise</span>
      </Link>
    </div>
  );
  if (items) {
    const products = await saleProductOpts();
    if (!products.length) return <Empty>No items yet. <Link className="text-navy underline" href="/stock/products/new">Add your first item</Link>, or <Link className="text-navy underline" href={`/sales/new?type=${type}`}>enter the sale by value</Link>.</Empty>;
    return (
      <>
        <PageHead title={wholesale ? "Wholesale sale" : "Retail sale"} sub="Exact items and quantities; stock goes down exactly." actions={switcher} />
        <SaleForm key={type} products={products} groups={groups} customers={customers} accounts={accounts} initial={{ channel: wholesale ? "WHOLESALE" : "RETAIL", date: todayStr(), partyId, note: "", discount: "", freight: "", lines: [], payments: [] }} />
      </>
    );
  }
  const [itemList, narrations] = await Promise.all([valueItemOpts(), narrationOpts()]);
  return (
    <>
      <PageHead
        title={wholesale ? "Wholesale sale" : "Retail sales"}
        sub={wholesale ? "One party's goods, by group" : <>The day&apos;s counter sales, by group. One total for the whole day? Use <Link className="text-navy underline" href="/sales/day-end">Day-end retail total</Link>.</>}
        actions={switcher}
      />
      <ValueSaleForm key={type} groups={groups} items={itemList} narrations={narrations} customers={customers} accounts={accounts} initial={{ channel: wholesale ? "WHOLESALE" : "RETAIL", date: todayStr(), partyId, note: "", lines: [], payments: [], credit: "", freight: "" }} />
    </>
  );
}
