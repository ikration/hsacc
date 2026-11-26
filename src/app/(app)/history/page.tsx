import Link from "next/link";
import { db } from "@/lib/db";
import { PageHead, Table, th, inputCls, btnGhost } from "@/components/ui";

const LINK: Record<string, (id: number) => string> = { voucher: (id) => `/history/voucher/${id}`, party: (id) => `/parties/${id}`, product: (id) => `/stock/products/${id}` };

export default async function HistoryPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const q = sp.q?.trim();
  const rows = await db.auditLog.findMany({ where: q ? { OR: [{ summary: { contains: q, mode: "insensitive" } }, { userName: { contains: q, mode: "insensitive" } }] } : {}, orderBy: { at: "desc" }, take: 300 });
  return (
    <>
      <PageHead title="History" sub="Every entry, edit, cancel, closing and reopening, with who did it." />
      <form className="mb-3 flex gap-2"><input name="q" defaultValue={q} placeholder="Search e.g. P-0012, cancelled, Qutub" className={`${inputCls} max-w-sm`} /><button className={btnGhost}>Search</button></form>
      <Table head={<tr><th className={th}>When</th><th className={th}>Who</th><th className={th}>What</th></tr>}>
        {rows.map((r) => (
          <tr key={r.id}>
            <td className="num">{r.at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}</td>
            <td>{r.userName}</td>
            <td>{LINK[r.entity] ? <Link className="text-navy" href={LINK[r.entity](r.entityId)}>{r.summary}</Link> : r.summary}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}
