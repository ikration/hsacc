import { MoneyFormPage } from "@/lib/money-page";
import { todayStr } from "@/lib/dates";
export default async function P() {
  return <MoneyFormPage title="Transfer between accounts" allowTypeSwitch={false} initial={{ type: "TRANSFER", date: todayStr(), partyId: null, accountId: null, toAccountId: null, expenseCategoryId: null, amount: "", note: "" }} />;
}
