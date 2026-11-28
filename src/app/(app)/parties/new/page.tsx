import { PageHead } from "@/components/ui";
import { PartyForm } from "@/components/party-form";

export default async function P({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const t = (await searchParams).type;
  return (
    <>
      <PageHead title={t === "SUPPLIER" ? "New supplier" : t === "CUSTOMER" ? "New customer" : "New customer or supplier"} />
      <PartyForm defaultType={t === "SUPPLIER" || t === "CUSTOMER" ? t : undefined} />
    </>
  );
}
