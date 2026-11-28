import MoneyList from "../money/page";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  return MoneyList({ searchParams: Promise.resolve({ ...sp, dir: "out", fixed: "1" }) });
}
