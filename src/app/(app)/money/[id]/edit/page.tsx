import { MoneyFormPage, loadMoneyInitial } from "@/lib/money-page";
export default async function P({ params }: { params: Promise<{ id: string }> }) {
  const initial = await loadMoneyInitial(Number((await params).id), ["RECEIPT", "PAYMENT"]);
  return <MoneyFormPage title="Edit entry" allowTypeSwitch={false} initial={initial} />;
}
