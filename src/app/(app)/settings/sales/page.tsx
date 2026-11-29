import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { PageHead, Card } from "@/components/ui";
import { NarrationForm, LedgerForm } from "@/components/sales-setup-forms";

export default async function SalesSetup() {
  const me = await getUser();
  if (me?.role !== "OWNER") redirect("/");
  const [narrations, ledgers, groups] = await Promise.all([
    db.narrationTemplate.findMany({ orderBy: [{ active: "desc" }, { useCount: "desc" }, { text: "asc" }] }),
    db.salesLedger.findMany({ orderBy: [{ active: "desc" }, { name: "asc" }] }),
    db.productGroup.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  return (
    <>
      <PageHead title="Sales ledgers & narrations" sub="The choices on the retail and wholesale sale screens. A group here only narrows the list; you can still type any narration on a sale." />
      <div className="space-y-4">
        <Card>
          <h2 className="mb-1 font-semibold">Narrations</h2>
          <p className="mb-3 text-sm text-mute">Most used first. Untick “Show” to hide one; old sales keep their narration.</p>
          <div className="space-y-3">
            {narrations.map((n) => <NarrationForm key={n.id} n={n} groups={groups} />)}
            <NarrationForm groups={groups} />
          </div>
        </Card>
        <Card>
          <h2 className="mb-1 font-semibold">Sales ledgers</h2>
          <p className="mb-3 text-sm text-mute">A ledger with a group is picked automatically when that group is chosen on a sale line.</p>
          <div className="space-y-3">
            {ledgers.map((l) => <LedgerForm key={l.id} l={l} groups={groups} />)}
            <LedgerForm groups={groups} />
          </div>
        </Card>
      </div>
    </>
  );
}
