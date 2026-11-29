import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { PageHead, Card } from "@/components/ui";
import { NarrationForm } from "@/components/sales-setup-forms";

export default async function SalesSetup() {
  const me = await getUser();
  if (me?.role !== "OWNER") redirect("/");
  const [narrations, groups] = await Promise.all([
    db.narrationTemplate.findMany({ orderBy: [{ active: "desc" }, { useCount: "desc" }, { text: "asc" }] }),
    db.productGroup.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  return (
    <>
      <PageHead title="Sale narrations" sub="The narration choices on the retail and wholesale sale screens. The sales ledger is set by itself from Retail or Wholesale. A group here only narrows the list; you can still type any narration on a sale." />
      <div className="space-y-4">
        <Card>
          <h2 className="mb-1 font-semibold">Narrations</h2>
          <p className="mb-3 text-sm text-mute">Most used first. Untick “Show” to hide one; old sales keep their narration.</p>
          <div className="space-y-3">
            {narrations.map((n) => <NarrationForm key={n.id} n={n} groups={groups} />)}
            <NarrationForm groups={groups} />
          </div>
        </Card>
      </div>
    </>
  );
}
