import { requireOwner } from "@/lib/auth";
import { reconcile } from "@/lib/reconcile";
import { PageHead, Table, th, Tag } from "@/components/ui";
import { PrintButton } from "@/components/print-button";

// Owner only, read-only: the same figures as scripts/reconcile-parties.sql, plus checks that the
// unified Parties figures agree with the books.
export default async function Reconcile() {
  await requireOwner();
  const { figures, checks } = await reconcile();
  return (
    <>
      <PageHead title="Check figures" sub="Read-only. Compare these with the figures saved before the update: every line should be the same." actions={<PrintButton />} />
      <h2 className="mb-2 font-semibold">Checks</h2>
      <Table head={<tr><th className={th}>Check</th><th className={th}>Result</th><th className={th}>Detail</th></tr>}>
        {checks.map((c) => (
          <tr key={c.label}>
            <td>{c.label}</td>
            <td>{c.ok ? <Tag tone="good">OK</Tag> : <Tag tone="bad">Check</Tag>}</td>
            <td className="num text-mute">{c.detail}</td>
          </tr>
        ))}
      </Table>
      <h2 className="mt-6 mb-2 font-semibold">Figures</h2>
      <Table head={<tr><th className={th}>#</th><th className={th}>Figure</th><th className={th}>Value</th></tr>}>
        {figures.map((f) => (
          <tr key={f.n}>
            <td className="num text-mute">{f.n}</td>
            <td>{f.check}</td>
            <td className="num">{f.value}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}
