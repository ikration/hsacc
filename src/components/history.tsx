import { db } from "@/lib/db";

export async function History({ entity, entityId }: { entity: string; entityId: number }) {
  const rows = await db.auditLog.findMany({ where: { entity, entityId }, orderBy: { at: "desc" }, take: 50 });
  if (!rows.length) return null;
  return (
    <div className="mt-6">
      <h2 className="mb-2 font-semibold">History</h2>
      <ul className="space-y-1 text-sm">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap gap-x-3 border-b border-line py-1.5">
            <span className="num text-mute">{r.at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}</span>
            <span className="font-medium">{r.userName}</span>
            <span>{r.summary}</span>
            {r.before && (
              <details className="w-full text-xs text-mute">
                <summary className="cursor-pointer">Before / after</summary>
                <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap rounded bg-bg p-2">{JSON.stringify({ before: r.before, after: r.after }, null, 1)}</pre>
              </details>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
