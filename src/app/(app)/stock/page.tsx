import Link from "next/link";
import { db } from "@/lib/db";
import { stockPosition } from "@/lib/ledger";
import { PageHead, LinkButton, Table, th, thR, Tag, Empty, Stat, inputCls, btnGhost, Card , SubNav, PURCHASE_TABS } from "@/components/ui";
import { fmtMoney, fmtQty, D, ZERO, Decimal } from "@/lib/num";
import { todayStr, isDateStr, fmtDateLong } from "@/lib/dates";

export default async function Stock({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const date = isDateStr(sp.date) ? sp.date : todayStr();
  const groupParam = sp.group === "none" ? "none" : Number(sp.group) || undefined;
  const q = sp.q?.toLowerCase().trim();
  const itemView = groupParam !== undefined || !!q || sp.view === "all" || sp.show === "low";
  const [all, groups] = await Promise.all([
    stockPosition(date, undefined, { groupId: groupParam }),
    db.productGroup.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, active: true } }),
  ]);
  const rows = all.filter(
    (r) => (r.product.active || !r.qty.isZero()) && (!q || r.product.name.toLowerCase().includes(q) || r.product.code?.toLowerCase().startsWith(q)) && (sp.show !== "low" || r.low || r.negative),
  );
  const value = rows.reduce((a, r) => a.plus(r.value), D(0));
  const noGroup = all.filter((r) => r.product.groupId === null).length;
  const groupName = groupParam === "none" ? "No group" : groups.find((g) => g.id === groupParam)?.name;

  // group summary
  type G = { id: number | null; name: string; items: number; value: Decimal; low: number; short: number };
  const gmap = new Map<number | null, G>();
  for (const r of rows) {
    const id = r.product.groupId;
    const g = gmap.get(id) ?? { id, name: r.product.group?.name ?? "No group", items: 0, value: ZERO, low: 0, short: 0 };
    g.items++;
    g.value = g.value.plus(r.value);
    if (r.low) g.low++;
    if (r.negative) g.short++;
    gmap.set(id, g);
  }
  for (const g of groups) if (g.active && !gmap.has(g.id)) gmap.set(g.id, { id: g.id, name: g.name, items: 0, value: ZERO, low: 0, short: 0 });
  const gRows = [...gmap.values()].sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : a.name.localeCompare(b.name)));
  const keep = (extra: Record<string, string>) => "/stock?" + new URLSearchParams({ ...(sp.date ? { date } : {}), ...extra }).toString();

  return (
    <>
      <SubNav items={PURCHASE_TABS} active="/stock" />
      <PageHead
        title={groupName ? `Stock · ${groupName}` : "Stock"}
        sub={`As at end of ${fmtDateLong(date)}`}
        actions={<><LinkButton href="/stock/groups">Groups</LinkButton><LinkButton href="/stock/adjust/new">Adjust / count</LinkButton><LinkButton href={`/stock/products/new${typeof groupParam === "number" ? `?group=${groupParam}` : ""}`} kind="brand">+ Item</LinkButton></>}
      />
      {noGroup > 0 && !groupParam && (
        <Card className="mb-3 border-red-200 bg-red-50 py-3 text-sm">
          <Link className="font-semibold text-bad underline" href="/stock/unassigned">{noGroup} item{noGroup === 1 ? "" : "s"} without a group</Link> can&apos;t be bought or sold until fixed.
        </Card>
      )}
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Stock value (avg cost)" value={fmtMoney(value)} tone="tint" />
        <Stat label="Items" value={rows.length} />
        <Stat label="Low stock" value={rows.filter((r) => r.low).length} tone={rows.some((r) => r.low) ? "bad" : undefined} href={keep({ ...(groupParam ? { group: String(groupParam) } : {}), show: "low" })} />
        <Stat label="Below zero" value={rows.filter((r) => r.negative).length} tone={rows.some((r) => r.negative) ? "bad" : undefined} href={keep({ ...(groupParam ? { group: String(groupParam) } : {}), show: "low" })} />
      </div>
      <form className="no-print mb-3 flex flex-wrap items-end gap-2">
        <label className="flex flex-col text-[13px] text-mute">As at<input type="date" name="date" defaultValue={date} className={`${inputCls} mt-1 w-40!`} /></label>
        <label className="flex flex-col text-[13px] text-mute">Group<select name="group" defaultValue={sp.group ?? ""} className={`${inputCls} mt-1 w-40!`}><option value="">All groups</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}<option value="none">No group</option></select></label>
        <label className="flex flex-col text-[13px] text-mute">Show<select name="show" defaultValue={sp.show ?? ""} className={`${inputCls} mt-1 w-40!`}><option value="">All</option><option value="low">Low or below zero</option></select></label>
        <label className="flex flex-col text-[13px] text-mute">Search item<input name="q" defaultValue={sp.q} placeholder="Name or code" className={`${inputCls} mt-1 w-44!`} /></label>
        <button className={btnGhost}>Show</button>
        {itemView ? <Link className="pb-3 text-sm text-navy" href={keep({})}>← By group</Link> : <Link className="pb-3 text-sm text-navy" href={keep({ view: "all" })}>All items →</Link>}
      </form>

      {!itemView ? (
        gRows.length === 0 ? <Empty>No groups yet. <Link className="text-navy underline" href="/stock/groups">Add your groups</Link>, then items.</Empty> : (
          <Table head={<tr><th className={th}>Group</th><th className={thR}>Items</th><th className={thR}>Stock value</th><th className={th}></th></tr>} foot={<tr><td>Total</td><td className="num text-right">{rows.length}</td><td className="num text-right">{fmtMoney(value)}</td><td /></tr>}>
            {gRows.map((g) => (
              <tr key={g.id ?? 0}>
                <td><Link className={`font-medium ${g.id === null ? "text-bad" : "text-navy"}`} href={keep({ group: g.id === null ? "none" : String(g.id) })}>{g.name}</Link></td>
                <td className="num text-right">{g.items}</td>
                <td className="num text-right">{fmtMoney(g.value)}</td>
                <td>{g.short > 0 && <Tag tone="bad">{g.short} short</Tag>} {g.low > 0 && <Tag tone="brand">{g.low} low</Tag>}</td>
              </tr>
            ))}
          </Table>
        )
      ) : rows.length === 0 ? <Empty>No items here. <Link className="text-navy underline" href="/stock/products/new">Add an item</Link>.</Empty> : (
        <Table head={<tr><th className={th}>Item</th><th className={th}>Group</th><th className={thR}>Qty</th><th className={thR}>Avg cost</th><th className={thR}>Value</th><th className={th}></th></tr>}
          foot={<tr><td colSpan={4}>Total</td><td className="num text-right">{fmtMoney(value)}</td><td /></tr>}>
          {rows.map((r) => (
            <tr key={r.product.id}>
              <td><Link className="font-medium text-navy" href={`/stock/products/${r.product.id}`}>{r.product.name}</Link>{r.product.code && <span className="ml-1 text-xs text-mute">{r.product.code}</span>}{!r.product.active && <> <Tag tone="mute">Inactive</Tag></>}</td>
              <td>{r.product.group?.name ?? <span className="text-bad">No group</span>}</td>
              <td className={`num text-right ${r.negative ? "font-semibold text-bad" : ""}`}>{fmtQty(r.qty)} {r.product.unit}</td>
              <td className="num text-right">{fmtMoney(r.avgCost)}</td>
              <td className="num text-right">{fmtMoney(r.value)}</td>
              <td>{r.negative ? <Tag tone="bad">Short</Tag> : r.low ? <Tag tone="brand">Low</Tag> : null}</td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}
