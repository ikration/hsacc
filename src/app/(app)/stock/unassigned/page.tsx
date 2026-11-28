import Link from "next/link";
import { db } from "@/lib/db";
import { PageHead, Empty, Notice } from "@/components/ui";
import { AssignForm } from "@/components/stock-forms";

export default async function Unassigned() {
  const [items, groups] = await Promise.all([
    db.product.findMany({ where: { groupId: null }, select: { id: true, name: true, unit: true }, orderBy: { name: "asc" } }),
    db.productGroup.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  return (
    <>
      <PageHead title="Items without a group" sub="These can't be bought or sold until each has a group." />
      {items.length === 0 ? (
        <Empty>Every item has a group.</Empty>
      ) : groups.length === 0 ? (
        <Notice tone="info">Add groups first in <Link className="underline" href="/stock/groups">Stock → Groups</Link>.</Notice>
      ) : (
        <AssignForm items={items} groups={groups} />
      )}
    </>
  );
}
