import Parties from "../parties/page";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  return Parties({ searchParams: Promise.resolve({ ...sp, type: "CUSTOMER", fixed: "1" }) });
}
