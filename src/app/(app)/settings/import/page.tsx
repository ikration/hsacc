import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { PageHead, Table, th, Tag, Empty } from "@/components/ui";
import { ImportForm } from "@/components/import-form";
import { UndoImportForm } from "@/components/cancel-form";
import { fmtDate } from "@/lib/dates";

type Summary = { added?: Record<string, number>; skipped?: string[]; flags?: number };

export default async function ImportPage() {
  const me = await getUser();
  if (me?.role !== "OWNER") redirect("/");
  const batches = await db.importBatch.findMany({ orderBy: { id: "desc" }, take: 30, include: { _count: { select: { vouchers: true, dayTotals: true } } } });
  const users = new Map((await db.user.findMany({ select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return (
    <>
      <PageHead title="Import from WhatsApp" sub="Adds purchases, day sales totals, receipts and payments from your shop's WhatsApp chats. Nothing already in the portal is changed, and the same message is never imported twice." />
      <ImportForm />
      <h2 className="mt-6 mb-2 font-semibold">Import history</h2>
      {batches.length === 0 ? (
        <Empty>No imports yet.</Empty>
      ) : (
        <Table head={<tr><th className={th}>When</th><th className={th}>Files</th><th className={th}>Added</th><th className={th}>By</th><th className={th}></th></tr>}>
          {batches.map((b) => {
            const s = (b.summary ?? {}) as Summary;
            const a = s.added ?? {};
            return (
              <tr key={b.id}>
                <td className="num whitespace-nowrap">#{b.id} · {fmtDate(b.createdAt)}</td>
                <td className="max-w-[240px] truncate">{b.source}</td>
                <td className="text-sm">{a.purchases ?? 0} purchases, {a.sales ?? 0} day totals, {a.receipts ?? 0} receipts, {a.payments ?? 0} payments{s.skipped?.length ? `, ${s.skipped.length} skipped` : ""}</td>
                <td>{users.get(b.userId) ?? ""}</td>
                <td>{b.undoneAt ? <Tag tone="mute">Undone {fmtDate(b.undoneAt)}</Tag> : b._count.vouchers + b._count.dayTotals > 0 ? <UndoImportForm id={b.id} /> : null}</td>
              </tr>
            );
          })}
        </Table>
      )}
    </>
  );
}
