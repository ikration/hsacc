import "server-only";
// The safe query engine of the AI Learning Centre. A query is a definition (QuerySpec), never SQL:
// it names one of the datasets below and may only filter, group, add up, sort and limit its rows.
// Every dataset is built from the app's own read functions (ledger.ts, sale-profit.ts, stock,
// dashboard.ts), so the figures are the same as the reports and nothing can be changed. The fields
// of each dataset are fixed and checked before a query runs.
import { db } from "../db";
import { chatTable, hiddenRows, type ChatTable } from "./chat-table";
import { D, ZERO, type Decimal } from "../num";
import { addDays, fromDate, monthStart, todayStr, toDate } from "../dates";
import { partyBalances, stockPosition, dailySummary } from "../ledger";
import { groupStockValues } from "../group-stock";
import { profitLines, type ProfitLine } from "../sale-profit";
import { salesByGroup } from "../dashboard";
import { nameKey } from "../quick-add";
import { fuzzyScore } from "./match";

// ---------- periods ----------

export const QUERY_PERIODS = ["today", "yesterday", "this_week", "last_7_days", "this_month", "last_month", "last_30_days", "last_90_days", "this_year", "last_365_days"] as const;
export type QueryPeriod = (typeof QUERY_PERIODS)[number];
const PERIOD_LABEL: Record<QueryPeriod, string> = { today: "today", yesterday: "yesterday", this_week: "this week", last_7_days: "last 7 days", this_month: "this month", last_month: "last month", last_30_days: "last 30 days", last_90_days: "last 90 days", this_year: "this year", last_365_days: "last 365 days" };

export function periodRange(p: QueryPeriod, today = todayStr()): { from: string; to: string; label: string } {
  const label = PERIOD_LABEL[p];
  switch (p) {
    case "today":
      return { from: today, to: today, label };
    case "yesterday":
      return { from: addDays(today, -1), to: addDays(today, -1), label };
    case "this_week": {
      const dow = (new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7; // Monday first
      return { from: addDays(today, -dow), to: today, label };
    }
    case "last_7_days":
      return { from: addDays(today, -6), to: today, label };
    case "this_month":
      return { from: monthStart(today), to: today, label };
    case "last_month": {
      const end = addDays(monthStart(today), -1);
      return { from: monthStart(end), to: end, label };
    }
    case "last_30_days":
      return { from: addDays(today, -29), to: today, label };
    case "last_90_days":
      return { from: addDays(today, -89), to: today, label };
    case "this_year": {
      // the Indian financial year, from 1 April
      const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
      return { from: `${m >= 4 ? y : y - 1}-04-01`, to: today, label };
    }
    case "last_365_days":
      return { from: addDays(today, -364), to: today, label };
  }
}

/** A period said in a question ("is mahine", "last month", "aaj"), or null. */
export function periodInText(text: string): QueryPeriod | null {
  const t = ` ${text.toLowerCase()} `;
  if (/ (aaj|today|abhi) /.test(t)) return "today";
  if (/ (kal|yesterday) /.test(t)) return "yesterday";
  if (/ (last month|pichhle mahine|pichle mahine|pichhla mahina|previous month) /.test(t)) return "last_month";
  if (/ (this month|is mahine|is mahina|monthly) /.test(t)) return "this_month";
  if (/ (this week|is hafte|weekly) /.test(t)) return "this_week";
  if (/ (this year|is saal|financial year) /.test(t)) return "this_year";
  if (/ (last 30 days|pichhle 30 din|30 din) /.test(t)) return "last_30_days";
  if (/ (last 7 days|pichhle 7 din|7 din|saat din) /.test(t)) return "last_7_days";
  return null;
}

// ---------- datasets ----------

type FieldType = "text" | "number" | "money" | "percent" | "date" | "bool";
export type Field = { key: string; label: string; type: FieldType; about: string };
type Row = Record<string, string | number | boolean | null>;
export type Dataset = {
  key: string;
  label: string;
  about: string;
  modules: string[];
  /** where the figures come from: the app's tables and calculations (shown when a query is checked) */
  source: string;
  /** whether it covers a date range (and the default one) */
  period: QueryPeriod | null;
  fields: Field[];
  load: (from: string, to: string) => Promise<Row[]>;
};

const num = (d: Decimal | null | undefined) => (d == null ? null : Math.round(Number(D(d).toString()) * 100) / 100);
const pct = (part: number | null, whole: number | null) => (part == null || !whole ? null : Math.round((part / whole) * 1000) / 10);
const daysSince = (d: string | null, today: string) => (d ? Math.round((toDate(today).getTime() - toDate(d).getTime()) / 86400000) : null);

/** Sales lines with profit only where a cost was entered (the app's rule: Cost pending lines have no profit). */
function lineProfit(l: ProfitLine) {
  return l.cost == null ? null : num(D(l.sales).minus(D(l.cost)));
}

/** Last sale date per item (item-wise sales, day-end lines). */
async function lastSoldByProduct(): Promise<Map<number, string>> {
  const rows = await db.$queryRaw<{ productId: number; last: Date }[]>`
    SELECT x."productId", MAX(x.d) AS last FROM (
      SELECT l."productId", v."date" AS d FROM "VoucherLine" l JOIN "Voucher" v ON v."id" = l."voucherId" WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."isReturn" = false
      UNION ALL
      SELECT s."productId", c."date" AS d FROM "SaleLine" s JOIN "DayClosing" c ON c."id" = s."dayClosingId"
    ) x GROUP BY x."productId"`;
  return new Map(rows.map((r) => [r.productId, fromDate(r.last)]));
}

/** Last purchase rate and last sale rate per item. */
async function lastRates(): Promise<{ buy: Map<number, number>; sell: Map<number, number> }> {
  const rows = await db.$queryRaw<{ productId: number; type: string; rate: number | null }[]>`
    SELECT DISTINCT ON (l."productId", v."type") l."productId", v."type"::text AS type,
      CASE WHEN l."rate" IS NOT NULL THEN l."rate"::float ELSE (l."amount" / NULLIF(l."qty", 0))::float END AS rate
    FROM "VoucherLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
    WHERE v."type" IN ('SALE', 'PURCHASE') AND v."status" = 'ACTIVE' AND v."isReturn" = false AND l."qty" > 0
    ORDER BY l."productId", v."type", v."date" DESC, v."id" DESC`;
  const buy = new Map<number, number>(), sell = new Map<number, number>();
  for (const r of rows) if (r.rate != null) (r.type === "PURCHASE" ? buy : sell).set(r.productId, Math.round(r.rate * 100) / 100);
  return { buy, sell };
}

export const DATASETS: Dataset[] = [
  {
    key: "items",
    label: "Items",
    about: "Every active item with its stock now, prices, and its sales and profit in the period.",
    modules: ["Inventory", "Stock valuation", "Purchase and selling prices", "Profit and margins"],
    source: "Product, ProductGroup, StockDay (stock at average cost), VoucherLine and SaleLine (sales), through the Stock and Profit reports' own calculations",
    period: "last_30_days",
    fields: [
      { key: "item", label: "Item", type: "text", about: "item name" },
      { key: "group", label: "Group", type: "text", about: "inventory group" },
      { key: "unit", label: "Unit", type: "text", about: "unit" },
      { key: "stock_qty", label: "Stock", type: "number", about: "quantity in stock now" },
      { key: "stock_value", label: "Stock value", type: "money", about: "stock value now at average cost" },
      { key: "low_stock", label: "Low stock", type: "bool", about: "at or below its low-stock level" },
      { key: "purchase_price", label: "Last purchase rate", type: "money", about: "rate of the last purchase" },
      { key: "sale_price", label: "Last sale rate", type: "money", about: "rate of the last item-wise sale" },
      { key: "price_margin_pct", label: "Price margin %", type: "percent", about: "(last sale rate − last purchase rate) ÷ last sale rate" },
      { key: "sold_qty", label: "Sold (qty)", type: "number", about: "quantity sold in the period" },
      { key: "sales", label: "Sales", type: "money", about: "sales value in the period" },
      { key: "profit", label: "Gross profit", type: "money", about: "profit in the period on sales with a cost entered" },
      { key: "margin_pct", label: "Margin %", type: "percent", about: "gross profit ÷ sales with a cost entered, in the period" },
      { key: "last_sold", label: "Last sold", type: "date", about: "date of the last sale ever" },
      { key: "days_since_sold", label: "Days since sold", type: "number", about: "days since the last sale (empty = never sold)" },
    ],
    async load(from, to) {
      const today = todayStr();
      const [stock, lines, last, rates] = await Promise.all([stockPosition(today), profitLines(from, to), lastSoldByProduct(), lastRates()]);
      const byItem = new Map<string, { qty: number; sales: number; costed: number; profit: number }>();
      for (const l of lines) {
        const r = byItem.get(l.item) ?? { qty: 0, sales: 0, costed: 0, profit: 0 };
        r.qty += num(l.qty) ?? 0;
        r.sales += num(l.sales) ?? 0;
        if (l.cost != null) {
          r.costed += num(l.sales) ?? 0;
          r.profit += lineProfit(l) ?? 0;
        }
        byItem.set(l.item, r);
      }
      return stock
        .filter((s) => s.product.active)
        .map((s) => {
          const id = s.product.id, m = byItem.get(s.product.name);
          const buy = rates.buy.get(id) ?? null, sell = rates.sell.get(id) ?? null;
          return {
            item: s.product.name,
            group: s.product.group?.name ?? null,
            unit: s.product.unit,
            stock_qty: num(s.qty),
            stock_value: num(s.value),
            low_stock: s.low,
            purchase_price: buy,
            sale_price: sell,
            price_margin_pct: buy != null && sell ? pct(sell - buy, sell) : null,
            sold_qty: m ? Math.round(m.qty * 1000) / 1000 : 0,
            sales: m ? Math.round(m.sales * 100) / 100 : 0,
            profit: m && m.costed ? Math.round(m.profit * 100) / 100 : null,
            margin_pct: m ? pct(m.profit, m.costed) : null,
            last_sold: last.get(id) ?? null,
            days_since_sold: daysSince(last.get(id) ?? null, today),
          };
        });
    },
  },
  {
    key: "groups",
    label: "Item groups",
    about: "Each inventory group with its stock value now and its sales and profit in the period.",
    modules: ["Item groups", "Stock valuation", "Retail sales", "Wholesale sales", "Profit and margins"],
    source: "ProductGroup, GroupStockCount and StockDay (group stock value), VoucherLine, SaleValueLine and SaleLine (sales by group), as on the Dashboard",
    period: "this_month",
    fields: [
      { key: "group", label: "Group", type: "text", about: "inventory group" },
      { key: "stock_value", label: "Stock value", type: "money", about: "stock value now" },
      { key: "sales", label: "Sales", type: "money", about: "sales in the period" },
      { key: "profit", label: "Gross profit", type: "money", about: "profit on sales with a cost entered" },
      { key: "margin_pct", label: "Margin %", type: "percent", about: "gross profit ÷ sales with a cost entered" },
    ],
    async load(from, to) {
      const [stock, sales, groups] = await Promise.all([groupStockValues(todayStr()), salesByGroup(from, to), db.productGroup.findMany({ select: { id: true, name: true } })]);
      const out = new Map<string, Row>();
      for (const g of groups) out.set(g.name, { group: g.name, stock_value: num(stock.get(g.id)?.value ?? ZERO), sales: 0, profit: null, margin_pct: null });
      for (const s of sales) {
        const r = out.get(s.name) ?? { group: s.name, stock_value: 0, sales: 0, profit: null, margin_pct: null };
        r.sales = num(s.sales);
        r.profit = D(s.costedSales).isZero() ? null : num(s.profit);
        r.margin_pct = pct(num(s.profit), num(s.costedSales));
        out.set(s.name, r);
      }
      return [...out.values()];
    },
  },
  {
    key: "sales",
    label: "Sales lines",
    about: "Every sale line in the period (retail and wholesale; item-wise, value lines and day-end lines), with profit where a cost was entered.",
    modules: ["Retail sales", "Wholesale sales", "Profit and margins", "Parties"],
    source: "Voucher (SALE), VoucherLine, SaleValueLine, SaleLine, DailySalesTotal, through the Profit report's lines",
    period: "this_month",
    fields: [
      { key: "date", label: "Date", type: "date", about: "sale date" },
      { key: "month", label: "Month", type: "text", about: "YYYY-MM of the sale" },
      { key: "number", label: "Bill", type: "text", about: "bill number" },
      { key: "channel", label: "Channel", type: "text", about: "Retail or Wholesale" },
      { key: "party", label: "Party", type: "text", about: "customer (empty = walk-in)" },
      { key: "group", label: "Group", type: "text", about: "inventory group" },
      { key: "item", label: "Item", type: "text", about: "item or narration" },
      { key: "qty", label: "Qty", type: "number", about: "quantity (item-wise lines)" },
      { key: "sales", label: "Sales", type: "money", about: "line sales value" },
      { key: "cost", label: "Cost", type: "money", about: "cost entered (empty = Cost pending)" },
      { key: "profit", label: "Gross profit", type: "money", about: "sales − cost, only when a cost was entered" },
      { key: "costed_sales", label: "Sales with cost", type: "money", about: "sales value when a cost was entered, else 0 (for margins)" },
    ],
    async load(from, to) {
      return (await profitLines(from, to)).map((l) => ({
        date: l.date,
        month: l.date.slice(0, 7),
        number: l.number,
        channel: l.channel === "RETAIL" ? "Retail" : "Wholesale",
        party: l.party,
        group: l.group,
        item: l.item,
        qty: num(l.qty),
        sales: num(l.sales),
        cost: num(l.cost),
        profit: lineProfit(l),
        costed_sales: l.cost == null ? 0 : num(l.sales),
      }));
    },
  },
  {
    key: "purchases",
    label: "Purchase lines",
    about: "Every purchase line in the period.",
    modules: ["Purchase entries", "Purchase and selling prices", "Parties"],
    source: "Voucher (PURCHASE) and VoucherLine",
    period: "this_month",
    fields: [
      { key: "date", label: "Date", type: "date", about: "purchase date" },
      { key: "month", label: "Month", type: "text", about: "YYYY-MM" },
      { key: "number", label: "Entry", type: "text", about: "entry number" },
      { key: "supplier", label: "Supplier", type: "text", about: "supplier" },
      { key: "item", label: "Item", type: "text", about: "item" },
      { key: "group", label: "Group", type: "text", about: "inventory group" },
      { key: "qty", label: "Qty", type: "number", about: "quantity" },
      { key: "rate", label: "Rate", type: "money", about: "rate per unit" },
      { key: "amount", label: "Amount", type: "money", about: "line amount" },
    ],
    async load(from, to) {
      const lines = await db.voucherLine.findMany({
        where: { voucher: { type: "PURCHASE", status: "ACTIVE", date: { gte: toDate(from), lte: toDate(to) } } },
        select: { qty: true, amount: true, rate: true, voucher: { select: { date: true, number: true, party: { select: { name: true } } } }, product: { select: { name: true, group: { select: { name: true } } } } },
        take: 20000,
      });
      return lines.map((l) => {
        const qty = num(l.qty), amount = num(l.amount);
        return { date: fromDate(l.voucher.date), month: fromDate(l.voucher.date).slice(0, 7), number: l.voucher.number, supplier: l.voucher.party?.name ?? null, item: l.product.name, group: l.product.group?.name ?? null, qty, rate: l.rate != null ? num(l.rate) : qty ? Math.round(((amount ?? 0) / qty) * 100) / 100 : null, amount };
      });
    },
  },
  {
    key: "parties",
    label: "Parties",
    about: "Every customer and supplier with what they owe or are owed now, their last payment, and their sales in the period.",
    modules: ["Parties", "Party statements and outstanding balances", "Payment receipts", "Supplier payments"],
    source: "Party, Voucher (sales, purchases, receipts, payments) and DayCredit, through the party balances the Parties page shows",
    period: "last_90_days",
    fields: [
      { key: "party", label: "Party", type: "text", about: "name" },
      { key: "type", label: "Type", type: "text", about: "Customer, Supplier or Both" },
      { key: "town", label: "Town", type: "text", about: "town" },
      { key: "receivable", label: "To receive", type: "money", about: "money they owe the shop now" },
      { key: "payable", label: "To pay", type: "money", about: "money the shop owes them now" },
      { key: "last_activity", label: "Last activity", type: "date", about: "last entry with them" },
      { key: "last_payment", label: "Last payment from them", type: "date", about: "last receipt from them" },
      { key: "days_since_payment", label: "Days since payment", type: "number", about: "days since their last receipt (empty = never)" },
      { key: "sales", label: "Sales", type: "money", about: "sales to them in the period" },
    ],
    async load(from, to) {
      const today = todayStr();
      const [bal, receipts, lines] = await Promise.all([
        partyBalances(),
        db.voucher.groupBy({ by: ["partyId"], where: { type: "RECEIPT", status: "ACTIVE", partyId: { not: null } }, _max: { date: true } }),
        profitLines(from, to),
      ]);
      const lastPay = new Map(receipts.map((r) => [r.partyId!, r._max.date ? fromDate(r._max.date) : null]));
      const sales = new Map<number, number>();
      for (const l of lines) if (l.partyId) sales.set(l.partyId, (sales.get(l.partyId) ?? 0) + (num(l.sales) ?? 0));
      return bal
        .filter((b) => b.party.active)
        .map((b) => ({
          party: b.party.name,
          type: b.party.type === "CUSTOMER" ? "Customer" : b.party.type === "SUPPLIER" ? "Supplier" : "Both",
          town: b.party.town,
          receivable: num(b.receive),
          payable: num(b.pay),
          last_activity: b.lastActivity,
          last_payment: lastPay.get(b.party.id) ?? null,
          days_since_payment: daysSince(lastPay.get(b.party.id) ?? null, today),
          sales: Math.round((sales.get(b.party.id) ?? 0) * 100) / 100,
        }));
    },
  },
  {
    key: "money",
    label: "Money entries",
    about: "Receipts from parties, payments to parties and expenses in the period.",
    modules: ["Payment receipts", "Supplier payments", "Cash flow"],
    source: "Voucher (RECEIPT, PAYMENT, EXPENSE) with Party, Account and ExpenseCategory",
    period: "this_month",
    fields: [
      { key: "date", label: "Date", type: "date", about: "date" },
      { key: "month", label: "Month", type: "text", about: "YYYY-MM" },
      { key: "number", label: "Entry", type: "text", about: "entry number" },
      { key: "type", label: "Type", type: "text", about: "Receipt, Payment or Expense" },
      { key: "party", label: "Party", type: "text", about: "party (receipts and payments)" },
      { key: "category", label: "Expense head", type: "text", about: "expense category" },
      { key: "account", label: "Account", type: "text", about: "cash / bank / UPI account" },
      { key: "amount", label: "Amount", type: "money", about: "amount" },
    ],
    async load(from, to) {
      const rows = await db.voucher.findMany({
        where: { type: { in: ["RECEIPT", "PAYMENT", "EXPENSE"] }, status: "ACTIVE", date: { gte: toDate(from), lte: toDate(to) } },
        select: { date: true, number: true, type: true, amount: true, party: { select: { name: true } }, account: { select: { name: true } }, expenseCategory: { select: { name: true } } },
        take: 20000,
      });
      return rows.map((v) => ({ date: fromDate(v.date), month: fromDate(v.date).slice(0, 7), number: v.number, type: v.type === "RECEIPT" ? "Receipt" : v.type === "PAYMENT" ? "Payment" : "Expense", party: v.party?.name ?? null, category: v.expenseCategory?.name ?? null, account: v.account?.name ?? null, amount: num(v.amount) }));
    },
  },
  {
    key: "daily",
    label: "Daily totals",
    about: "One row per day: retail and wholesale sales, profit, purchases and expenses (as the Daily report).",
    modules: ["Daily, weekly and monthly reports", "Retail sales", "Wholesale sales", "Profit and margins", "Cash flow"],
    source: "The Daily report's totals (sales of every kind, purchases, expenses)",
    period: "this_month",
    fields: [
      { key: "date", label: "Date", type: "date", about: "date" },
      { key: "month", label: "Month", type: "text", about: "YYYY-MM" },
      { key: "retail_sales", label: "Retail sales", type: "money", about: "retail sales" },
      { key: "wholesale_sales", label: "Wholesale sales", type: "money", about: "wholesale sales" },
      { key: "sales", label: "Total sales", type: "money", about: "all sales" },
      { key: "costed_sales", label: "Sales with cost", type: "money", about: "sales with a cost entered" },
      { key: "profit", label: "Gross profit", type: "money", about: "profit on sales with a cost entered" },
      { key: "purchases", label: "Purchases", type: "money", about: "purchases" },
      { key: "expenses", label: "Expenses", type: "money", about: "expenses" },
    ],
    async load(from, to) {
      return (await dailySummary(from, to)).map((d) => ({ date: d.date, month: d.date.slice(0, 7), retail_sales: num(d.retailSales), wholesale_sales: num(d.wholesaleSales), sales: num(d.sales), costed_sales: num(d.costedSales), profit: num(d.profit), purchases: num(d.purchases), expenses: num(d.expenses) }));
    },
  },
];
export const datasetOf = (key: string) => DATASETS.find((d) => d.key === key);

// ---------- query definitions ----------

const OPS = ["eq", "ne", "gt", "gte", "lt", "lte", "contains", "empty", "not_empty", "true", "false"] as const;
const FNS = ["sum", "count", "avg", "min", "max", "pct_of"] as const;
export type Filter = { field: string; op: (typeof OPS)[number]; value?: string | number };
export type Metric = { fn: (typeof FNS)[number]; field?: string; of?: string; as: string; label?: string };
export type QuerySpec = {
  dataset: string;
  /** a fixed period, or "{period}" to take it from the question (falls back to the dataset's default) */
  period?: QueryPeriod | "{period}";
  filters?: Filter[];
  groupBy?: string[];
  metrics?: Metric[];
  /** columns to show when not grouping (default: all) */
  columns?: string[];
  sort?: { field: string; dir: "asc" | "desc" }[];
  limit?: number;
  /** values taken from the question: "{party}", "{item}", "{group}" in filter values */
  params?: ("party" | "item" | "group")[];
};
export type Check = { name: string; ok: boolean; detail: string };

/** Checks a definition against the datasets: dataset, every field, operators, limits. */
export function checkSpec(raw: unknown): { ok: boolean; checks: Check[]; spec: QuerySpec | null } {
  const checks: Check[] = [];
  const s = (raw && typeof raw === "object" ? raw : {}) as Partial<QuerySpec>;
  const ds = typeof s.dataset === "string" ? datasetOf(s.dataset) : undefined;
  checks.push({ name: "Uses an existing dataset", ok: !!ds, detail: ds ? `${ds.label}: ${ds.source}` : `Unknown dataset "${String(s.dataset)}". Known: ${DATASETS.map((d) => d.key).join(", ")}.` });
  if (!ds) return { ok: false, checks, spec: null };
  const fieldKeys = new Set(ds.fields.map((f) => f.key));
  const typeOf = (k: string) => ds.fields.find((f) => f.key === k)?.type;
  const metricNames = new Set((s.metrics ?? []).map((m) => m?.as));
  const bad: string[] = [];
  const isField = (k: unknown) => typeof k === "string" && fieldKeys.has(k);
  for (const f of s.filters ?? []) {
    if (!isField(f?.field)) bad.push(`filter field "${f?.field}"`);
    else if (!OPS.includes(f.op)) bad.push(`operator "${f.op}"`);
    else if (["gt", "gte", "lt", "lte"].includes(f.op) && !["number", "money", "percent", "date"].includes(typeOf(f.field)!)) bad.push(`"${f.op}" on text field "${f.field}"`);
    else if (!["empty", "not_empty", "true", "false"].includes(f.op) && (f.value === undefined || f.value === "")) bad.push(`a value for "${f.field}"`);
  }
  for (const g of s.groupBy ?? []) if (!isField(g)) bad.push(`group field "${g}"`);
  for (const m of s.metrics ?? []) {
    if (!m || !FNS.includes(m.fn) || !m.as || !/^[a-z_]{1,30}$/.test(m.as)) bad.push(`metric ${JSON.stringify(m)}`);
    else if (m.fn !== "count" && !isField(m.field)) bad.push(`metric field "${m.field}"`);
    else if (m.fn === "pct_of" && !isField(m.of)) bad.push(`metric "of" field "${m.of}"`);
  }
  for (const c of s.columns ?? []) if (!isField(c)) bad.push(`column "${c}"`);
  for (const o of s.sort ?? []) if (!isField(o?.field) && !metricNames.has(o?.field)) bad.push(`sort field "${o?.field}"`);
  if (s.groupBy?.length && s.columns?.length) bad.push("columns together with groupBy (grouped rows show the group fields and metrics)");
  checks.push({ name: "Every field exists in the dataset", ok: !bad.length, detail: bad.length ? `Not valid: ${bad.join("; ")}.` : `Checked against ${ds.fields.length} known fields.` });
  const periodOk = s.period === undefined || s.period === "{period}" || (QUERY_PERIODS as readonly string[]).includes(s.period);
  checks.push({ name: "Period is valid", ok: periodOk && (ds.period !== null || !s.period), detail: !periodOk ? `Unknown period "${s.period}".` : ds.period === null && s.period ? "This dataset has no period." : s.period ? `Period: ${s.period}.` : ds.period ? `Default period: ${ds.period}.` : "No period (figures as of now)." });
  const limit = s.limit ?? 20;
  checks.push({ name: "Returns a limited number of rows", ok: Number.isInteger(limit) && limit >= 1 && limit <= 200, detail: `At most ${limit} rows.` });
  const params = (s.params ?? []).filter((p) => ["party", "item", "group"].includes(p));
  checks.push({ name: "Read-only", ok: true, detail: "Runs on the app's own read functions; it cannot add, change or delete anything." });
  const ok = checks.every((c) => c.ok);
  return { ok, checks, spec: ok ? { dataset: ds.key, period: s.period, filters: s.filters ?? [], groupBy: s.groupBy ?? [], metrics: s.metrics ?? [], columns: s.columns ?? [], sort: s.sort ?? [], limit, params } : null };
}

export type QueryResult = { columns: { key: string; label: string; type: FieldType }[]; rows: (string | number | boolean | null)[][]; total: number; period: { from: string; to: string; label: string } | null; ms: number };

const cmp = (a: unknown, b: unknown) => {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
};

/** Runs a checked definition. `values` fills {party}/{item}/{group}/{period} from the question. */
export async function runSpec(spec: QuerySpec, values: { party?: string; item?: string; group?: string; period?: QueryPeriod | null; range?: { from: string; to: string; label: string } } = {}): Promise<QueryResult> {
  const t0 = Date.now();
  const ds = datasetOf(spec.dataset)!;
  const p = spec.period === "{period}" ? (values.period ?? ds.period) : (spec.period ?? ds.period);
  // exact dates asked for ("1 se 10 december") replace the named period, where the query takes one
  const range = spec.period === "{period}" && values.range ? values.range : p ? periodRange(p) : null;
  let rows = await ds.load(range?.from ?? todayStr(), range?.to ?? todayStr());
  const fill = (v: unknown) => (typeof v === "string" ? v.replace(/\{(party|item|group)\}/g, (_, k: "party" | "item" | "group") => values[k] ?? "") : v);
  for (const f of spec.filters ?? []) {
    const v = fill(f.value);
    const named = typeof f.value === "string" && /\{(party|item|group)\}/.test(f.value);
    rows = rows.filter((r) => {
      const x = r[f.field];
      switch (f.op) {
        case "eq":
          return named ? x != null && (nameKey(String(x)) === nameKey(String(v)) || fuzzyScore(String(x), String(v)) >= 80) : typeof x === "number" ? x === Number(v) : String(x ?? "").toLowerCase() === String(v).toLowerCase();
        case "ne":
          return typeof x === "number" ? x !== Number(v) : String(x ?? "").toLowerCase() !== String(v).toLowerCase();
        case "contains":
          return x != null && nameKey(String(x)).includes(nameKey(String(v)));
        case "gt":
          return x != null && cmp(x, typeof x === "number" ? Number(v) : v) > 0;
        case "gte":
          return x != null && cmp(x, typeof x === "number" ? Number(v) : v) >= 0;
        case "lt":
          return x != null && cmp(x, typeof x === "number" ? Number(v) : v) < 0;
        case "lte":
          return x != null && cmp(x, typeof x === "number" ? Number(v) : v) <= 0;
        case "empty":
          return x == null || x === "";
        case "not_empty":
          return x != null && x !== "";
        case "true":
          return x === true;
        case "false":
          return x === false;
      }
    });
  }
  const field = (k: string) => ds.fields.find((f) => f.key === k)!;
  let columns: QueryResult["columns"];
  let out: Row[];
  if (spec.groupBy?.length || spec.metrics?.length) {
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      const k = JSON.stringify((spec.groupBy ?? []).map((g) => r[g]));
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    if (!groups.size && !spec.groupBy?.length) groups.set("[]", []);
    const sum = (rs: Row[], k: string) => rs.reduce((t, r) => t + (typeof r[k] === "number" ? (r[k] as number) : 0), 0);
    out = [...groups.entries()].map(([k, rs]) => {
      const row: Row = {};
      (spec.groupBy ?? []).forEach((g, i) => (row[g] = (JSON.parse(k) as Row[keyof Row][])[i]));
      for (const m of spec.metrics ?? []) {
        const vals = m.field ? rs.map((r) => r[m.field!]).filter((x): x is number => typeof x === "number") : [];
        row[m.as] =
          m.fn === "count" ? rs.length
          : m.fn === "sum" ? Math.round(sum(rs, m.field!) * 100) / 100
          : m.fn === "avg" ? (vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100 : null)
          : m.fn === "min" ? (vals.length ? Math.min(...vals) : null)
          : m.fn === "max" ? (vals.length ? Math.max(...vals) : null)
          : pct(sum(rs, m.field!), sum(rs, m.of!));
      }
      return row;
    });
    columns = [
      ...(spec.groupBy ?? []).map((g) => ({ key: g, label: field(g).label, type: field(g).type })),
      ...(spec.metrics ?? []).map((m) => ({ key: m.as, label: m.label || (m.fn === "count" ? "Count" : `${m.fn === "pct_of" ? "%" : m.fn} ${field(m.field!).label}`), type: (m.fn === "count" ? "number" : m.fn === "pct_of" ? "percent" : field(m.field!).type) as FieldType })),
    ];
  } else {
    out = rows;
    const keys = spec.columns?.length ? spec.columns : ds.fields.map((f) => f.key);
    columns = keys.map((k) => ({ key: k, label: field(k).label, type: field(k).type }));
  }
  if (spec.sort?.length) {
    // empty values always last, whatever the direction
    const by = (x: unknown, y: unknown, dir: "asc" | "desc") => (x == null && y == null ? 0 : x == null ? 1 : y == null ? -1 : (dir === "desc" ? -1 : 1) * cmp(x, y));
    out = [...out].sort((a, b) => {
      for (const o of spec.sort!) {
        const c = by(a[o.field], b[o.field], o.dir);
        if (c) return c;
      }
      return 0;
    });
  }
  const total = out.length;
  out = out.slice(0, spec.limit ?? 20);
  return { columns, rows: out.map((r) => columns.map((c) => r[c.key] ?? null)), total, period: range, ms: Date.now() - t0 };
}

// ---------- describing ----------

const OP_WORDS: Record<string, string> = { eq: "is", ne: "is not", gt: ">", gte: "≥", lt: "<", lte: "≤", contains: "contains", empty: "is empty", not_empty: "is not empty", true: "is yes", false: "is no" };

/** The definition in plain words (the "proposed query logic" shown for review). */
export function describeSpec(spec: QuerySpec): string {
  const ds = datasetOf(spec.dataset);
  if (!ds) return "Unknown dataset.";
  const label = (k: string) => ds.fields.find((f) => f.key === k)?.label ?? spec.metrics?.find((m) => m.as === k)?.label ?? k;
  const parts = [`From ${ds.label} (${ds.source})`];
  if (ds.period) parts.push(`period: ${spec.period === "{period}" ? `as asked (default ${ds.period.replace(/_/g, " ")})` : (spec.period ?? ds.period).replace(/_/g, " ")}`);
  if (spec.filters?.length) parts.push("where " + spec.filters.map((f) => `${label(f.field)} ${OP_WORDS[f.op]}${f.value !== undefined ? ` ${f.value}` : ""}`).join(" and "));
  if (spec.groupBy?.length) parts.push("grouped by " + spec.groupBy.map(label).join(", "));
  if (spec.metrics?.length) parts.push("showing " + spec.metrics.map((m) => (m.fn === "count" ? "count" : m.fn === "pct_of" ? `${label(m.field!)} as % of ${label(m.of!)}` : `${m.fn} of ${label(m.field!)}`)).join(", "));
  if (spec.sort?.length) parts.push("sorted by " + spec.sort.map((o) => `${label(o.field)} ${o.dir === "desc" ? "high to low" : "low to high"}`).join(", "));
  parts.push(`top ${spec.limit ?? 20}`);
  return parts.join("; ") + ".";
}

const inr = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
export function fmtValue(v: string | number | boolean | null, type: FieldType): string {
  if (v == null || v === "") return "—";
  if (type === "money") return "₹" + inr.format(Number(v));
  if (type === "percent") return `${v}%`;
  if (type === "bool") return v ? "Yes" : "No";
  if (type === "number") return inr.format(Number(v));
  return String(v);
}

/** A result as a short chat reply: the title, then one line per row with only the figures that matter. */
export function resultText(title: string, r: QueryResult, sort: { field: string }[] = [], max = 10): string {
  return tableText(resultTable(title, r, sort, max));
}

/** The plain-text form of a chat table (for older app versions, the log and reading aloud). */
export function tableText(t: ChatTable): string {
  if (!t.rows.length) return t.head;
  const lines = t.rows.slice(0, t.show ?? t.rows.length).map((row) => "• " + row[0] + (row.length > 1 ? ": " + row.slice(1).map((v, j) => `${t.columns[j + 1].label} ${v}`).join(" · ") : ""));
  const hidden = hiddenRows(t);
  return `${t.head}:\n${lines.join("\n")}${hidden ? `\n…and ${hidden} more` : ""}`;
}

const SHORT: Record<string, string> = { "Sold (qty)": "Sold", "Gross profit": "Profit", "Total sales": "Sales", "Last purchase rate": "Buy rate", "Last sale rate": "Sale rate", "Price margin %": "Margin %", "Days since sold": "Days unsold", "Days since payment": "Days unpaid", "Last payment from them": "Last paid", "Sales with cost": "Costed sales" };
const whole = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const cell = (v: string | number | boolean | null, type: FieldType) => (type === "money" && v != null && v !== "" ? (Number(v) < 0 ? "−₹" : "₹") + whole.format(Math.abs(Number(v))) : fmtValue(v, type));
const isNum = (t: FieldType) => t === "money" || t === "number" || t === "percent";

/**
 * A result as a compact chat table: the first column (the name), the column(s) it is sorted by, then
 * other figures up to three in all. Text columns after the first (group, unit …) and dates are left
 * out unless the result has nothing else, so the answer shows what the question asked and no more.
 */
export function resultTable(title: string, r: QueryResult, sort: { field: string }[] = [], max = 10): ChatTable {
  const head = `${title}${r.period ? ` (${r.period.label})` : ""}${r.rows.length ? "" : ": nothing found."}`;
  const idx = r.columns.map((_, i) => i);
  const keep = [0];
  for (const o of sort) {
    const i = r.columns.findIndex((c) => c.key === o.field);
    if (i > 0 && !keep.includes(i) && keep.length < 4) keep.push(i);
  }
  for (const i of idx) if (keep.length < 4 && !keep.includes(i) && isNum(r.columns[i].type)) keep.push(i);
  if (keep.length === 1) for (const i of idx) if (keep.length < 3 && !keep.includes(i)) keep.push(i);
  const cols = keep.map((i) => r.columns[i]);
  return chatTable(head, cols.map((c, j) => [SHORT[c.label] ?? c.label, j > 0 && isNum(c.type)]), r.rows.map((row) => keep.map((i) => cell(row[i], r.columns[i].type))), r.total, max);
}

/** The fields Gemini may use when it proposes a query (a compact catalogue, not the data). */
export function catalogText() {
  return DATASETS.map((d) => `${d.key}${d.period ? ` [period, default ${d.period}]` : " [now]"}: ${d.about} Fields: ${d.fields.map((f) => `${f.key}(${f.type})`).join(", ")}`).join("\n");
}
