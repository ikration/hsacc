import { notFound, redirect } from "next/navigation";
import { db } from "@/lib/db";
import { PageHead } from "@/components/ui";
import { PartyForm } from "@/components/party-form";
import { History } from "@/components/history";
import { D } from "@/lib/num";
import { getUser } from "@/lib/auth";
import { partyCategories } from "@/lib/options";

export default async function P({ params }: { params: Promise<{ id: string }> }) {
  const p = await db.party.findUnique({ where: { id: Number((await params).id) } });
  if (!p) notFound();
  if (p.mergedIntoId) redirect(`/parties/${p.mergedIntoId}`);
  const [user, categories] = await Promise.all([getUser(), partyCategories()]);
  const s = (v: string | null) => v ?? "";
  return (
    <>
      <PageHead title={`Edit ${p.name}`} />
      <PartyForm
        isOwner={user?.role === "OWNER"}
        categories={categories}
        p={{ id: p.id, name: p.name, type: p.type, contactPerson: s(p.contactPerson), phone: s(p.phone), whatsapp: s(p.whatsapp), email: s(p.email), address: s(p.address), town: s(p.town), category: s(p.category), notes: s(p.notes), opening: D(p.openingBalance).toNumber(), active: p.active }}
      />
      <History entity="party" entityId={p.id} />
    </>
  );
}
