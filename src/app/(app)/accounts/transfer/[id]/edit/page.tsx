import { MoneyFormPage, loadMoneyInitial } from "@/lib/money-page";
export default async function P({ params }: { params: Promise<{ id: string }> }) {
  return <MoneyFormPage title="Edit transfer" allowTypeSwitch={false} initial={await loadMoneyInitial(Number((await params).id), ["TRANSFER"])} />;
}
