// What each predefined query is called and which records it reads, for the question log.
import { STANDARD } from "./catalog";

/** One query run for a message, as kept in AiTurn.query. */
export type QueryRun = {
  op: string;
  /** read (a figure), entry (an entry prepared for Confirm), action (saved / discarded), meta (talk) */
  type: string;
  title: string;
  /** the database tables behind it */
  source: string;
  /** what it was asked for and what that became: the dates, the party / item found … */
  filters: Record<string, unknown>;
  rows: number | null;
  ms: number;
  ok: boolean;
  error?: string;
};

const SALES = "Voucher, VoucherLine, SaleValueLine, DayClosing, DailySalesTotal";
const ACCOUNTS = "Account, Voucher, VoucherPayment, DayReceipt";
const PARTIES = "Party, Voucher, VoucherPayment";
const STOCK = "StockDay, Product, VoucherLine";
const INFO: Record<string, [string, string]> = {
  get_sales_summary: ["Sales total", SALES],
  get_sales_by_day: ["Sales day by day", SALES],
  get_sales_list: ["Sale bills", "Voucher, VoucherLine, SaleValueLine"],
  get_top_selling: ["Top sellers", SALES],
  get_purchases: ["Purchases", "Voucher, VoucherLine"],
  get_cash_bank: ["Cash and bank balance", ACCOUNTS],
  get_collections: ["Money collected", `${SALES}, VoucherPayment`],
  get_money: ["Receipts, payments or expenses", "Voucher"],
  get_outstanding: ["Receivable / payable", PARTIES],
  get_party_balance: ["Party balance", PARTIES],
  search_party: ["Find a party", "Party"],
  get_stock: ["Stock in hand", STOCK],
  get_stock_movement: ["Item movement", STOCK],
  get_stock_value: ["Stock value", `ProductGroup, ${STOCK}`],
  get_item: ["Item details and rates", STOCK],
  get_profit: ["Gross profit", SALES],
  get_report: ["Summary report", `${SALES}, ${ACCOUNTS}`],
  get_entry: ["One entry by number", "Voucher, VoucherLine"],
  approved_report: ["Approved saved query", "saved query"],
  sales_split: ["Retail and wholesale sales", SALES],
  expenses_on: ["Expenses on a head", "Voucher, ExpenseCategory"],
  money_flow: ["Money in and out", ACCOUNTS],
  last_entries: ["Last entries", "Voucher"],
  compare: ["Two periods compared", SALES],
  party_items: ["What a party bought", SALES],
  party_item: ["An item sold to a party", SALES],
  item_buyers: ["Who bought an item", SALES],
  figures_for: ["Sales and profit of one party / item / group", SALES],
  bill_count: ["Number of bills", "Voucher"],
  sales_days: ["Best / worst / average sales day", SALES],
  net_profit: ["Net profit", SALES],
  dues_both: ["Receivable and payable", PARTIES],
  returns: ["Returns", "Voucher"],
  party_statement: ["Party statement", PARTIES],
  create_sale: ["New sale", "AiDraft"],
  create_purchase: ["New purchase", "AiDraft"],
  record_receipt: ["New receipt", "AiDraft"],
  record_payment: ["New payment", "AiDraft"],
  record_expense: ["New expense", "AiDraft"],
  record_transfer: ["New transfer", "AiDraft"],
  confirm_entry: ["Entry saved", "Voucher"],
  discard_entry: ["Entry discarded", "AiDraft"],
  chat: ["Greeting / help", ""],
  clarify: ["Question back", ""],
};

/** The name of a query for people: "Sales total", or the standard list's own title. */
export function titleOf(op: string, params: Record<string, unknown> = {}): string {
  if (op === "standard_report") return STANDARD[String(params.key)]?.title ?? "Standard list";
  return INFO[op]?.[0] ?? op.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}
export function sourceOf(op: string, params: Record<string, unknown> = {}): string {
  if (op === "standard_report") return `report: ${STANDARD[String(params.key)]?.spec.dataset ?? ""}`;
  return INFO[op]?.[1] ?? "AiDraft";
}
