import { MoneyFormPage } from "@/lib/money-page";
import { todayStr } from "@/lib/dates";

export default async function NewMoney({ searchParams }: { searchParams: Promise<{ type?: string; party?: string; invoice?: string }> }) {
  const sp = await searchParams;
  const type = sp.type === "RECEIPT" ? "RECEIPT" : "PAYMENT";
  return (
    <MoneyFormPage
      title="Payment / Receipt"
      allowTypeSwitch
      initial={{ type, date: todayStr(), partyId: sp.party ? Number(sp.party) : null, accountId: null, toAccountId: null, expenseCategoryId: null, amount: "", note: "", ...(type === "RECEIPT" && Number(sp.invoice) ? { picks: { [Number(sp.invoice)]: "" } } : {}) }}
    />
  );
}
