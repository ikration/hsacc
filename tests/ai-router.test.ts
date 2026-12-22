import { it, beforeAll, expect } from "vitest";

// The fixed rules answer only what they fully understand: a shop-wide total never answers a question
// about one party or item ("Rahul ko kitni sale hui" is Rahul's sales, not the shop's). null = Gemini reads it.
import { db } from "@/lib/db";
import { route } from "@/lib/ai/router";
import { resetDb } from "./reset";
beforeAll(async () => {
  await resetDb();
  const g = await db.productGroup.create({ data: { name: "Filters" } });
  await db.product.createMany({ data: ["Filter Sada Medium", "Filter Sada Large", "Commander Bag", "Lunch Box", "Water Bottle 1L", "Cash Box"].map((name) => ({ name, groupId: g.id })) });
  await db.party.createMany({ data: [{ name: "Rahul", type: "CUSTOMER" }, { name: "Zubair Traders", type: "SUPPLIER" }, { name: "Ali Bhai", type: "CUSTOMER" }, { name: "Sharma Ji", type: "CUSTOMER" }] });
});
const Q: [string, string | null][] = [
  ["aaj kitni sale hui", "get_sales_summary"],
  ["Rahul ko kitni sale hui", "get_sales_list"],
  ["Rahul ko is mahine kitna maal becha", "get_sales_list"],
  ["Commander bag kitne me becha", "get_item"],
  ["Commander bag ka last sale rate", null],
  ["Zubair ne kitna diya", "get_money"],
  ["Zubair ko kitna diya", "get_money"],
  ["Zubair se kitna lena hai", "get_party_balance"],
  ["Rahul se kitna lena hai", "get_party_balance"],
  ["Rahul ka hisaab", "get_party_balance"],
  ["hisaab batao", "get_report"],
  ["aaj ka hisaab", "get_report"],
  ["dukaan ka hisaab", "get_report"],
  ["Rahul ka pura hisaab dikhao", "get_party_balance"],
  ["filter sada medium ka hisaab", null],
  ["filter sada medium kitne bache", "get_stock"],
  ["filter sada med", "get_item"],
  ["cash kitna hai", "get_cash_bank"],
  ["cash box kitne hai", "get_stock"],
  ["cash box ka rate", "get_item"],
  ["kal ka kharcha", "get_money"],
  ["chai ka kharcha kitna hua", null],
  ["kisne udhaar diya", null],
  ["Rahul ka udhaar", "get_party_balance"],
  ["sabse zyada kaun sa item bika", "get_top_selling"],
  ["filter kitne bike is mahine", "get_stock_movement"],
  ["water bottle kitna bika", "get_stock_movement"],
  ["profit kitna hua", "get_profit"],
  ["filter pe profit kitna hai", null],
  ["Rahul se payment aaya kya", "get_money"],
  ["aaj kitna paisa aaya", "get_money"],
  ["upi me kitna aaya", null],
  ["bank me kitna hai", "get_cash_bank"],
  ["aaj ki upi sale", "get_sales_summary"],
  ["aaj cash sale kitni", "get_sales_summary"],
  ["purchase kitni hui", "get_purchases"],
  ["Zubair se kitni purchase hui", "get_purchases"],
  ["last bill dikhao", null],
  ["aaj ke bills", "get_sales_list"],
  ["Rahul ke bills", "get_sales_list"],
  ["stock kitna hai", "get_stock"],
  ["low stock", "get_stock"],
  ["kaun sa maal khatam ho raha hai", "get_stock"],
  ["stock ki value", "get_stock_value"],
  ["Rahul ka number", "search_party"],
  ["mera report", "get_report"],
  ["kal kitne customer aaye", null],
  ["is mahine ka kharcha kitna", "get_money"],
  ["Ali bhai ka balance", "get_party_balance"],
  ["total udhaar kitna hai", "get_outstanding"],
  ["supplier ko kitna dena hai", "get_outstanding"],
  ["Zubair ko kitna dena hai", "get_party_balance"],
  ["sale kitni", "get_sales_summary"],
  ["aaj ki sale me kitna mila kitna baaki", "get_sales_summary"],
  ["sales received and pending today", "get_sales_summary"],
  ["is mahine ki sale kitni udhaar", "get_sales_summary"],
  ["sales date wise", "get_sales_by_day"],
  ["is mahine ki sale day wise", "get_sales_by_day"],
  ["total sales date wise out of which how much recived and pending", "get_sales_by_day"],
  ["har din ki sale", "get_sales_by_day"],
  ["commander bag ki sale", "get_stock_movement"],
  ["commander bag stock", "get_stock"],
  ["sada filter ka stock", "get_stock"],
  ["kitne filter bache hai", null],
  ["kitna collection hua", "get_collections"],
  ["Rahul se collection", "get_money"],
  ["expense report", "get_money"],
  ["Sharma ji ka kitna baaki hai", "get_party_balance"],
  ["Ali bhai ne aaj kitna diya", "get_money"],
  ["lunch box ka stock kitna hai", "get_stock"],
  ["lunch box ka rate kya hai", "get_item"],
  ["aaj ka profit", "get_profit"],
  ["is mahine ki sale", "get_sales_summary"],
  ["chai pe kitna kharcha hua", null],
  ["Rahul ko kal kya becha", "get_sales_list"],
  ["galat hai", null],
  ["Rahul ko maal diya", null],
  ["Zubair se maal liya", null],
  ["kaun sa maal kam hai", "get_stock"],
];
it("routes everyday questions to the right answer, and leaves the rest to Gemini", async () => {
  const wrong: string[] = [];
  for (const [q, want] of Q) {
    const got = (await route(q, { hasDraft: false, draftSensitive: false }))?.op ?? null;
    if (got !== want) wrong.push(`${q} => ${got} (want ${want})`);
  }
  expect(wrong).toEqual([]);
});
