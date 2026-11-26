import { MoneyDetail } from "@/lib/money-page";
export default async function P({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  return <MoneyDetail id={Number((await params).id)} types={["RECEIPT", "PAYMENT"]} saved={!!(await searchParams).saved} />;
}
