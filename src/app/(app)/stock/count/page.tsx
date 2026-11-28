import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { PageHead, Card, Table, th, thR, Empty, SubNav, PURCHASE_TABS } from "@/components/ui";
import { GroupCountForm, DeleteCountForm } from "@/components/sales-setup-forms";
import { groupStockValues } from "@/lib/group-stock";
import { fmtMoney } from "@/lib/num";
import { fmtDate, todayStr } from "@/lib/dates";

export default async function GroupCount() {
  const today = todayStr();
  const [me, groups, counts, now] = await Promise.all([
    getUser(),
    db.productGroup.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    db.groupStockCount.findMany({ orderBy: [{ date: "desc" }, { id: "desc" }], take: 100, include: { group: { select: { name: true } } } }),
    groupStockValues(today),
  ]);
  return (
    <>
      <SubNav items={PURCHASE_TABS} active="/stock" />
      <PageHead title="Group stock count" sub="When you count a group's stock, enter its value at cost. From that date the group's stock value starts from your count instead of the estimate." />
      <Card className="mb-4">
        <GroupCountForm groups={groups} today={today} />
        <p className="mt-2 text-sm text-mute">
          Estimated now: {groups.map((g) => `${g.name} ${fmtMoney(now.get(g.id)?.value ?? 0)}`).join(" · ") || "no groups yet"}
        </p>
      </Card>
      <h2 className="mb-2 font-semibold">Counts entered</h2>
      {counts.length === 0 ? (
        <Empty>No counts yet. Stock values are estimated from purchases and sales until you enter one.</Empty>
      ) : (
        <Table head={<tr><th className={th}>Date</th><th className={th}>Group</th><th className={thR}>Counted value</th><th className={th}>Note</th><th className={th}></th></tr>}>
          {counts.map((c) => (
            <tr key={c.id}>
              <td className="num">{fmtDate(c.date)}</td>
              <td>{c.group.name}</td>
              <td className="num text-right">{fmtMoney(c.value)}</td>
              <td>{c.note}</td>
              <td>{me?.role === "OWNER" && <DeleteCountForm id={c.id} />}</td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}
