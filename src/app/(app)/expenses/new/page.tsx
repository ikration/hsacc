import { MoneyFormPage } from "@/lib/money-page";
import { todayStr } from "@/lib/dates";
export default async function P() {
  return <MoneyFormPage title="New expense" allowTypeSwitch={false} initial={{ type: "EXPENSE", date: todayStr(), partyId: null, accountId: null, toAccountId: null, expenseCategoryId: null, amount: "", note: "" }} />;
}
