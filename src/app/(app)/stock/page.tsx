import Link from "next/link";
import { db } from "@/lib/db";
import { stockPosition } from "@/lib/ledger";
import { PageHead, LinkButton, Table, th, thR, Tag, Empty, Stat, inputCls, btnGhost } from "@/components/ui";
import { fmtMoney, fmtQty, D } from "@/lib/num";
import { todayStr, isDateStr, fmtDateLong } from "@/lib/dates";

export default async function Stock({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const date = isDateStr(sp.date) ? sp.date : todayStr();
  const [all, groups] = await Promise.all([stockPosition(date), db.productGroup.findMany({ orderBy: { name: "asc" } })]);
  const q = sp.q?.toLowerCase().trim();
  const rows = all.filter(
    (r) => (r.product.active || !r.qty.isZero()) && (!sp.group || String(r.product.groupId) === sp.group) && (!q || r.product.name.toLowerCase().includes(q)) && (sp.show !== "low" || r.low || r.negative),
  );
  const value = rows.reduce((a, r) => a.plus(r.value), D(0));
  return (
    <>
      <PageHead
        title="Stock"
        sub={`As at end of ${fmtDateLong(date)}`}
        actions={<><LinkButton href="/stock/adjust/new">Adjust / count</LinkButton><LinkButton href="/stock/products/new" kind="brand">+ Product</LinkButton></>}
      />
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Stock value (avg cost)" value={fmtMoney(value)} tone="tint" />
        <Stat label="Products" value={rows.length} />
        <Stat label="Low stock" value={all.filter((r) => r.low).length} tone={all.some((r) => r.low) ? "bad" : undefined} href="/stock?show=low" />
        <Stat label="Below zero" value={all.filter((r) => r.negative).length} tone={all.some((r) => r.negative) ? "bad" : undefined} href="/stock?show=low" />
      </div>
      <form className="no-print mb-3 flex flex-wrap items-end gap-2">
        <label className="flex flex-col text-[13px] text-mute">As at<input type="date" name="date" defaultValue={date} className={`${inputCls} mt-1 w-40!`} /></label>
        <label className="flex flex-col text-[13px] text-mute">Group<select name="group" defaultValue={sp.group ?? ""} className={`${inputCls} mt-1 w-40!`}><option value="">All</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
        <label className="flex flex-col text-[13px] text-mute">Show<select name="show" defaultValue={sp.show ?? ""} className={`${inputCls} mt-1 w-40!`}><option value="">All</option><option value="low">Low or below zero</option></select></label>
        <label className="flex flex-col text-[13px] text-mute">Search<input name="q" defaultValue={sp.q} className={`${inputCls} mt-1 w-44!`} /></label>
        <button className={btnGhost}>Show</button>
      </form>
      {rows.length === 0 ? <Empty>No products yet. <Link className="text-navy underline" href="/stock/products/new">Add your first product</Link>.</Empty> : (
        <Table head={<tr><th className={th}>Product</th><th className={th}>Group</th><th className={thR}>Qty</th><th className={thR}>Avg cost</th><th className={thR}>Value</th><th className={th}></th></tr>}
          foot={<tr><td colSpan={4}>Total</td><td className="num text-right">{fmtMoney(value)}</td><td /></tr>}>
          {rows.map((r) => (
            <tr key={r.product.id}>
              <td><Link className="font-medium text-navy" href={`/stock/products/${r.product.id}`}>{r.product.name}</Link>{!r.product.active && <> <Tag tone="mute">Inactive</Tag></>}</td>
              <td>{r.product.group?.name ?? "–"}</td>
              <td className={`num text-right ${r.negative ? "text-bad font-semibold" : ""}`}>{fmtQty(r.qty)} {r.product.unit}</td>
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
