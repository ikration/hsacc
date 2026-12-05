import Link from "next/link";
import { requireOwner } from "@/lib/auth";
import { possibleDuplicates, ROLE_LABEL } from "@/lib/parties";
import { partyBalances } from "@/lib/ledger";
import { PageHead, Empty, Tag } from "@/components/ui";
import { MergeForm } from "@/components/party-merge-forms";
import { NetBadge } from "@/components/party-bits";

export default async function Duplicates() {
  await requireOwner();
  const [pairs, bals] = await Promise.all([possibleDuplicates(), partyBalances()]);
  const bal = new Map(bals.map((b) => [b.party.id, b]));
  return (
    <>
      <PageHead title="Possible duplicates" sub="Records that may be the same business: same mobile number or a similar name. Nothing is merged unless you confirm it." />
      {pairs.length === 0 ? (
        <Empty>No possible duplicates found. Every party looks like a separate business.</Empty>
      ) : (
        <ul className="space-y-3">
          {pairs.map((p) => (
            <li key={`${p.a.id}-${p.b.id}`} className="rounded-xl border border-line bg-white p-4">
              <div className="mb-2 flex flex-wrap gap-1.5">{p.reasons.map((r) => <Tag key={r} tone={/Same/.test(r) ? "brand" : "mute"}>{r}</Tag>)}</div>
              <div className="mb-3 grid gap-2 sm:grid-cols-2">
                {[p.a, p.b].map((x) => {
                  const b = bal.get(x.id);
                  return (
                    <div key={x.id} className="rounded-[10px] border border-line px-3 py-2 text-sm">
                      <Link href={`/parties/${x.id}`} className="font-semibold text-navy">{x.name}</Link>
                      <div className="text-[12.5px] text-mute">{[ROLE_LABEL[x.type], x.phone, !x.active && "Inactive"].filter(Boolean).join(" · ")}</div>
                      {b && <div className="mt-1 text-[13px]">Receivable (In) {b.receive.toFixed(2)} · Payable (Out) {b.pay.toFixed(2)} · <NetBadge net={b.balance} /></div>}
                    </div>
                  );
                })}
              </div>
              <MergeForm a={{ id: p.a.id, name: p.a.name }} b={{ id: p.b.id, name: p.b.name }} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
