import { PageHead } from "@/components/ui";
import { PartyForm } from "@/components/party-form";
import { partyCategories } from "@/lib/options";

export default async function P({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const t = (await searchParams).type;
  return (
    <>
      <PageHead title="New party" sub="A customer, a supplier, or both. One record per business." />
      <PartyForm defaultType={t === "SUPPLIER" || t === "CUSTOMER" || t === "BOTH" ? t : undefined} categories={await partyCategories()} />
    </>
  );
}
