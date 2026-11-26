import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { PageHead } from "@/components/ui";
import { PartyForm } from "@/components/party-form";
import { History } from "@/components/history";
import { D } from "@/lib/num";
export default async function P({ params }: { params: Promise<{ id: string }> }) {
  const p = await db.party.findUnique({ where: { id: Number((await params).id) } });
  if (!p) notFound();
  return (<><PageHead title={`Edit ${p.name}`} /><PartyForm p={{ id: p.id, name: p.name, type: p.type, phone: p.phone ?? "", town: p.town ?? "", opening: D(p.openingBalance).toNumber(), active: p.active }} /><History entity="party" entityId={p.id} /></>);
}
