import Link from "next/link";
import { PageHead, Notice } from "@/components/ui";
import { ProductForm } from "@/components/product-form";
import { groupOpts } from "@/lib/options";

export default async function NewProduct({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const groups = await groupOpts();
  return (
    <>
      <PageHead title="New item" sub={<>Opening stock goes in Stock → Adjust / count → Opening stock. Many items? <Link className="text-navy underline" href="/stock/import">Import from Excel</Link>.</>} />
      {groups.length === 0 ? (
        <Notice tone="info">Add a group first in <Link className="underline" href="/stock/groups">Stock → Groups</Link>. Every item must belong to a group.</Notice>
      ) : (
        <ProductForm groups={groups} defaultGroupId={Number(sp.group) || undefined} />
      )}
    </>
  );
}
