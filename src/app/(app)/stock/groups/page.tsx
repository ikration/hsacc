import Link from "next/link";
import { db } from "@/lib/db";
import { PageHead, Card, LinkButton, Tag } from "@/components/ui";
import { GroupForm } from "@/components/stock-forms";

export default async function Groups() {
  const [groups, counts, none] = await Promise.all([
    db.productGroup.findMany({ orderBy: { name: "asc" } }),
    db.product.groupBy({ by: ["groupId"], _count: true, where: { active: true } }),
    db.product.count({ where: { groupId: null } }),
  ]);
  const cnt = new Map(counts.map((c) => [c.groupId, c._count]));
  return (
    <>
      <PageHead title="Inventory groups" sub="Every item belongs to one group. Purchases, sales and reports are grouped by these." actions={<><LinkButton href="/stock/import">Import items</LinkButton><LinkButton href="/stock/products/new" kind="brand">+ Item</LinkButton></>} />
      {none > 0 && (
        <Card className="mb-3 border-red-200 bg-red-50">
          <Link className="font-semibold text-bad underline" href="/stock/unassigned">{none} item{none === 1 ? "" : "s"} without a group</Link>
          <span className="text-sm text-mute"> can&apos;t be bought or sold until they get one.</span>
        </Card>
      )}
      <Card className="mb-3"><GroupForm /></Card>
      <div className="space-y-2">
        {groups.map((g) => (
          <Card key={g.id} className="py-3">
            <div className="mb-1 flex items-center gap-2 text-sm">
              <Link className="font-semibold text-navy" href={`/stock?group=${g.id}`}>{cnt.get(g.id) ?? 0} active items</Link>
              {!g.active && <Tag tone="mute">Inactive</Tag>}
            </div>
            <GroupForm g={{ id: g.id, name: g.name, active: g.active }} />
          </Card>
        ))}
      </div>
    </>
  );
}
