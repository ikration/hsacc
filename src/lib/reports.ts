// Report tables shared by the Reports screen and the Excel export, so both always agree.
import { db } from "./db";
import { dailySummary, stockPosition, partyBalances, partyStatement, accountBook, LEDGER_KINDS, type LedgerKind, type PartyBalance } from "./ledger";
import { groupReport, type Period } from "./group-reports";
import { salesRegister } from "./register";
import { PAY_WAYS, wholesaleByParty, wholesalePayments, type PayWay, type WholesalePay } from "./wholesale-pay";
import { ensureStock } from "./stock";
import { invoiceDues, settledOn, unsettledReceipts } from "./settlements";
import { inPayShow, payLimits, payRecords, PAY_RATINGS, PAY_SHOW, type PayShow } from "./pay-record";
import { Prisma } from "@prisma/client";
import { D, Decimal, ZERO, fmtMoney } from "./num";
import { marginPct, markupPct } from "./costing";
import { fmtDate, fromDate, todayStr } from "./dates";
import { isMonthStr, monthLabel, monthlySales, monthsTotal, parseMonths, type ChannelMonth } from "./monthly-sales";
import { profitLines, profitTotals, profitBySale, profitByItem, profitByParty, COST_FILTERS, type CostFilter, type ProfitTotals } from "./sale-profit";

export type Col = { key: string; label: string; kind?: "money" | "qty" | "pct" | "text" | "date" };
/** summary: headline figures shown above the table (and in the PDF / Excel); note: a warning line. */
export type Report = { title: string; columns: Col[]; rows: Record<string, string | number | boolean | Decimal | null>[]; total?: Record<string, string | number | Decimal | null>; summary?: { label: string; value: string; tone?: "good" | "bad" | "warn"; /** opens the parties behind the figure */ pay?: PayWay }[]; note?: string };

const pct = (v: Decimal | null) => (v === null ? null : v.toDecimalPlaces(1));
/** Each channel's share of the day's (or period's) sales, in %. */
const shares = (retail: Decimal, wholesale: Decimal, total: Decimal) =>
  total.isZero() ? { retailShare: null, wholesaleShare: null } : { retailShare: pct(retail.div(total).times(100)), wholesaleShare: pct(wholesale.div(total).times(100)) };

export const REPORTS = {
  salesmonthly: "Monthly sales & margin",
  groups: "Group-wise",
  register: "Sales register",
  daily: "Daily sales & profit",
  wholesalepay: "Wholesale: cash, bank, credit",
  monthly: "Monthly summary",
  profit: "Sales profit",
  products: "Profit by item (stock cost)",
  stock: "Stock & valuation",
  expenses: "Expenses by category",
  ledger: "Party ledger",
  outstanding: "Party outstanding",
  receivable: "Receivables",
  payable: "Payables",
  partysales: "Party-wise sales",
  partypurchases: "Party-wise purchases",
  partyreceipts: "Receipts by party",
  partypayments: "Payments by party",
  invoices: "Invoice-wise receipts",
  payrecord: "Credit parties: who pays on time",
  customers: "Party-wise wholesale profit",
} as const;
/** Reports about parties: they take a search box (name or mobile). */
export const PARTY_REPORTS = ["outstanding", "receivable", "payable", "partysales", "partypurchases", "partyreceipts", "partypayments", "invoices", "payrecord", "customers"];
export type ReportKey = keyof typeof REPORTS;

export type ProfitView = "sale" | "item" | "party";
export const PROFIT_VIEWS: Record<ProfitView, string> = { sale: "Sales-wise", item: "Item-wise", party: "Party-wise" };
export const parseProfitView = (v: unknown): ProfitView => (v === "item" || v === "party" ? v : "sale");

export type ReportParams = { from: string; to: string; party?: number; account?: number; group?: number; item?: number; period?: Period; channel?: "RETAIL" | "WHOLESALE"; q?: string; kind?: LedgerKind | "";
  /** Sales profit only: view, item name search and cost-entry status */
  by?: ProfitView; itemQ?: string; cost?: CostFilter;
  /** Wholesale by payment only: the parties who bought this way, instead of day by day */
  pay?: PayWay;
  /** Monthly sales & margin only: the latest month shown (YYYY-MM) and how many months */
  month?: string; months?: number;
  /** party statement only: the dates actually chosen (none = the whole history) */
  stFrom?: string; stTo?: string;
  /** payment record only: good payers, late payers or too early to say */
  pays?: PayShow };

/** Name or mobile search used by the party reports. */
function partyMatch(q: string | undefined) {
  const t = q?.toLowerCase().trim();
  if (!t) return () => true;
  const digits = t.replace(/\D/g, "");
  return (name: string | null, phone?: string | null) => (name ?? "").toLowerCase().includes(t) || (digits.length >= 3 && (phone ?? "").replace(/\D/g, "").includes(digits));
}
const balanceRows = (rows: PartyBalance[]) => rows.map((r) => ({ name: r.party.name, phone: r.party.phone ?? "", receive: r.receive.gt(0) ? r.receive : null, pay: r.pay.gt(0) ? r.pay : null, net: r.balance.isZero() ? null : r.balance, last: r.lastActivity }));
const sumOf = <T,>(rows: T[], f: (r: T) => Decimal | null) => rows.reduce((a, r) => a.plus(f(r) ?? ZERO), ZERO);
type MoneyByParty = { pid: number | null; name: string | null; phone: string | null; n: bigint; amount: Prisma.Decimal; cash: Prisma.Decimal | null; bank: Prisma.Decimal | null };

export async function buildReport(key: string, p: ReportParams): Promise<Report> {
  switch (key) {
    case "groups": {
      const period = p.period ?? "total";
      const { byItem, rows } = await groupReport({ from: p.from, to: p.to, groupId: p.group, productId: p.item, period, channel: p.channel });
      const t = (k: "openingValue" | "purchaseValue" | "otherInValue" | "sales" | "cost" | "profit" | "closingValue") => rows.reduce((a, r) => a.plus(r[k]), ZERO);
      const showOther = rows.some((r) => !r.otherInValue.isZero());
      const columns: Col[] = [
        ...(period !== "total" ? [{ key: "period", label: period === "day" ? "Date" : period === "month" ? "Month" : "Year", kind: (period === "day" ? "date" : "text") as Col["kind"] }] : []),
        { key: "name", label: byItem ? "Item" : "Group" },
        ...(byItem ? [] : [{ key: "items", label: "Items", kind: "qty" as const }]),
        { key: "openingQty", label: "Opening qty", kind: "qty" },
        { key: "openingValue", label: "Opening value", kind: "money" },
        { key: "purchaseQty", label: "Purchase qty", kind: "qty" },
        { key: "purchaseValue", label: "Purchase value", kind: "money" },
        ...(showOther ? [{ key: "otherInValue", label: "Opening entry / adj. value", kind: "money" as const }] : []),
        { key: "soldQty", label: "Sales qty", kind: "qty" },
        { key: "sales", label: "Sales value", kind: "money" },
        { key: "cost", label: "Cost of goods sold", kind: "money" },
        { key: "profit", label: "Gross profit", kind: "money" },
        { key: "margin", label: "Margin %", kind: "pct" },
        { key: "closingQty", label: "Closing qty", kind: "qty" },
        { key: "closingValue", label: "Closing value", kind: "money" },
      ];
      return {
        title: `${byItem ? "Item-wise" : "Group-wise"}${p.channel ? (p.channel === "RETAIL" ? " retail" : " wholesale") : ""} ${p.from === p.to ? fmtDate(p.from) : `${fmtDate(p.from)} to ${fmtDate(p.to)}`}`,
        columns,
        rows: rows.map((r) => ({ ...r, margin: pct(r.margin), _key: r.key })),
        total:
          period === "total"
            ? { name: "Total", openingValue: t("openingValue"), purchaseValue: t("purchaseValue"), otherInValue: t("otherInValue"), sales: t("sales"), cost: t("cost"), profit: t("profit"), margin: pct(marginPct(t("profit"), t("sales"))), closingValue: t("closingValue") }
            : { name: "Total", purchaseValue: t("purchaseValue"), sales: t("sales"), cost: t("cost"), profit: t("profit"), margin: pct(marginPct(t("profit"), t("sales"))) },
      };
    }
    case "daily": {
      const rows = await dailySummary(p.from, p.to);
      const t = (k: keyof (typeof rows)[number]) => rows.reduce((a, r) => a.plus(r[k] as Decimal), ZERO);
      return {
        title: `Daily sales ${fmtDate(p.from)} to ${fmtDate(p.to)}`,
        columns: [
          { key: "date", label: "Date", kind: "date" },
          { key: "retailSales", label: "Retail sales", kind: "money" },
          { key: "retailProfit", label: "Retail profit", kind: "money" },
          { key: "retailMargin", label: "Retail margin", kind: "pct" },
          { key: "retailShare", label: "Retail share", kind: "pct" },
          { key: "wholesaleSales", label: "Wholesale sales", kind: "money" },
          { key: "wholesaleProfit", label: "Wholesale profit", kind: "money" },
          { key: "wholesaleMargin", label: "Wholesale margin", kind: "pct" },
          { key: "wholesaleShare", label: "Wholesale share", kind: "pct" },
          { key: "sales", label: "Total sales", kind: "money" },
          { key: "profit", label: "Gross profit", kind: "money" },
          { key: "margin", label: "Margin %", kind: "pct" },
          { key: "pendingSales", label: "Cost pending sales", kind: "money" },
          { key: "purchases", label: "Purchases", kind: "money" },
          { key: "expenses", label: "Expenses", kind: "money" },
          { key: "status", label: "Day", kind: "text" },
        ],
        // profit and margin % only from sales with a cost entered; the rest is shown as Cost pending
        rows: rows.map((r) => ({ ...r, ...shares(r.retailSales, r.wholesaleSales, r.sales), retailMargin: pct(marginPct(r.retailProfit, r.retailCosted)), wholesaleMargin: pct(marginPct(r.wholesaleProfit, r.wholesaleCosted)), pendingSales: r.pendingSales.isZero() ? null : r.pendingSales, margin: pct(marginPct(r.profit, r.costedSales)), status: r.holiday ? "Leave" : r.status === "CLOSED" ? "Closed" : r.status === "OPEN" ? "Open" : "" })),
        total: { date: "Total", retailSales: t("retailSales"), retailProfit: t("retailProfit"), retailMargin: pct(marginPct(t("retailProfit"), t("retailCosted"))), wholesaleSales: t("wholesaleSales"), wholesaleProfit: t("wholesaleProfit"), wholesaleMargin: pct(marginPct(t("wholesaleProfit"), t("wholesaleCosted"))), ...shares(t("retailSales"), t("wholesaleSales"), t("sales")), sales: t("sales"), profit: t("profit"), margin: pct(marginPct(t("profit"), t("costedSales"))), pendingSales: t("pendingSales"), purchases: t("purchases"), expenses: t("expenses") },
        note: t("pendingSales").isZero() ? undefined : incompleteNote(t("pendingSales")),
      };
    }
    case "wholesalepay": {
      const { rows, total } = await wholesalePayments(p.from, p.to);
      const freight = rows.some((r) => !r.freight.isZero()), unknown = rows.some((r) => !r.unknown.isZero());
      const line = (r: WholesalePay) => ({ ...r, creditShare: r.billed.isZero() ? null : pct(r.credit.div(r.billed).times(100)) });
      const part = (label: string, v: Decimal, pay?: PayWay) => ({ pay, label: `${label}${total.billed.isZero() ? "" : ` · ${v.div(total.billed).times(100).toFixed(1)}%`}`, value: fmtMoney(v) });
      const summary = rows.length
        ? [
            { label: freight ? "Wholesale with freight" : "Wholesale sales", value: fmtMoney(total.billed) },
            part("Sold in cash", total.cash, "cash"),
            part("Sold in bank / UPI", total.bank, "bank"),
            part("Sold on credit", total.credit, "credit"),
            ...(unknown ? [{ ...part("Cash / bank not recorded", total.unknown), tone: "warn" as const }] : []),
          ]
        : undefined;
      if (p.pay) {
        const way = p.pay;
        const list = (await wholesaleByParty(p.from, p.to)).filter((x) => !x[way].isZero()).sort((a, b) => b[way].cmp(a[way]));
        const sum = list.reduce((a, x) => a.plus(x[way]), ZERO);
        const share = (v: Decimal) => (sum.isZero() ? null : pct(v.div(sum).times(100)));
        const bills = (x: (typeof list)[number]) => x.bills.filter((b) => !b[way].isZero()).length;
        return {
          title: `Wholesale ${way === "credit" ? "on credit" : way === "cash" ? "in cash" : "in bank / UPI"}, by party, ${p.from === p.to ? fmtDate(p.from) : `${fmtDate(p.from)} to ${fmtDate(p.to)}`}`,
          columns: [
            { key: "name", label: "Party" },
            { key: "phone", label: "Phone" },
            { key: "bills", label: "Bills", kind: "qty" },
            { key: "amount", label: PAY_WAYS[way], kind: "money" },
            { key: "share", label: "Share", kind: "pct" },
            { key: "billed", label: "All wholesale", kind: "money" },
          ],
          rows: list.map((x) => ({ name: x.name, phone: x.phone ?? "", bills: bills(x), amount: x[way], share: share(x[way]), billed: x.billed, _pid: x.id })),
          total: { name: `Total (${list.length})`, bills: list.reduce((a, x) => a + bills(x), 0), amount: sum, share: share(sum), billed: sumOf(list, (x) => x.billed) },
          summary,
        };
      }
      return {
        title: `Wholesale by payment ${p.from === p.to ? fmtDate(p.from) : `${fmtDate(p.from)} to ${fmtDate(p.to)}`}`,
        columns: [
          { key: "date", label: "Date", kind: "date" },
          { key: "sales", label: "Wholesale sales", kind: "money" },
          ...(freight ? [{ key: "freight", label: "Freight", kind: "money" as const }] : []),
          { key: "cash", label: "Cash", kind: "money" },
          { key: "bank", label: "Bank / UPI", kind: "money" },
          { key: "credit", label: "On credit", kind: "money" },
          ...(unknown ? [{ key: "unknown", label: "Cash / bank not recorded", kind: "money" as const }] : []),
          { key: "creditShare", label: "Credit %", kind: "pct" },
        ],
        rows: rows.map((r) => ({ date: r.date, ...line(r) })),
        total: { date: "Total", ...line(total) },
        summary,
      };
    }
    case "salesmonthly": {
      const toMonth = isMonthStr(p.month) ? p.month : todayStr().slice(0, 7);
      const months = parseMonths(p.months);
      const rows = await monthlySales(toMonth, months);
      const t = monthsTotal(rows);
      const status = (c: ChannelMonth) => (c.sales.isZero() ? "" : c.complete ? "Complete" : `Incomplete: ${fmtMoney(c.pendingSales)} cost pending`);
      const line = (r: { retail: ChannelMonth; wholesale: ChannelMonth; total: ChannelMonth; marginPct: Decimal | null }) => ({
        retail: r.retail.sales,
        retailMargin: r.retail.costedSales.isZero() ? null : r.retail.margin,
        wholesale: r.wholesale.sales,
        wholesaleMargin: r.wholesale.costedSales.isZero() ? null : r.wholesale.margin,
        total: r.total.sales,
        totalMargin: r.total.costedSales.isZero() ? null : r.total.margin,
        pct: r.marginPct,
        pending: r.total.pendingSales.isZero() ? null : r.total.pendingSales,
        status: status(r.total),
      });
      const latest = rows[0];
      return {
        title: `Monthly sales & margin: ${monthLabel(rows[rows.length - 1].month)} to ${monthLabel(toMonth)}`,
        columns: [
          { key: "month", label: "Month", kind: "text" },
          { key: "retail", label: "Retail sales", kind: "money" },
          { key: "retailMargin", label: "Retail margin", kind: "money" },
          { key: "wholesale", label: "Wholesale sales", kind: "money" },
          { key: "wholesaleMargin", label: "Wholesale margin", kind: "money" },
          { key: "total", label: "Total sales", kind: "money" },
          { key: "totalMargin", label: "Total margin", kind: "money" },
          { key: "pct", label: "Margin %", kind: "pct" },
          { key: "pending", label: "Cost pending sales", kind: "money" },
          { key: "status", label: "Margin status", kind: "text" },
        ],
        rows: rows.map((r) => ({ month: r.label, _month: r.month, ...line(r) })),
        total: { month: `Total (${months} months)`, ...line(t) },
        summary: [
          { label: `${monthLabel(latest.month)} retail`, value: fmtMoney(latest.retail.sales) },
          { label: `${monthLabel(latest.month)} wholesale`, value: fmtMoney(latest.wholesale.sales) },
          { label: `${monthLabel(latest.month)} total`, value: fmtMoney(latest.total.sales) },
          { label: `${monthLabel(latest.month)} margin`, value: latest.total.costedSales.isZero() ? "Cost pending" : `${fmtMoney(latest.total.margin)}${latest.marginPct ? ` · ${latest.marginPct.toFixed(1)}%` : ""}`, tone: latest.total.complete ? "good" : "warn" },
          { label: `${months} months total`, value: fmtMoney(t.total.sales) },
          { label: `${months} months margin`, value: t.total.costedSales.isZero() ? "Cost pending" : fmtMoney(t.total.margin), tone: t.total.complete ? "good" : "warn" },
        ],
        note: t.total.complete
          ? undefined
          : `Margin incomplete: ${fmtMoney(t.total.pendingSales)} of sales in these months have no cost or margin entered (Cost pending). Margins shown are only for the sales with a cost entered, and Margin % is shown only for months where every sale has a cost. Add the cost by editing those sales or day-end totals.`,
      };
    }
    case "monthly": {
      const rows = await dailySummary(p.from, p.to);
      const m = new Map<string, { sales: Decimal; costed: Decimal; pending: Decimal; cost: Decimal; profit: Decimal; rs: Decimal; ws: Decimal; purchases: Decimal; expenses: Decimal }>();
      for (const r of rows) {
        const k = r.date.slice(0, 7);
        const a = m.get(k) ?? { sales: ZERO, costed: ZERO, pending: ZERO, cost: ZERO, profit: ZERO, rs: ZERO, ws: ZERO, purchases: ZERO, expenses: ZERO };
        m.set(k, { sales: a.sales.plus(r.sales), costed: a.costed.plus(r.costedSales), pending: a.pending.plus(r.pendingSales), cost: a.cost.plus(r.cost), profit: a.profit.plus(r.profit), rs: a.rs.plus(r.retailSales), ws: a.ws.plus(r.wholesaleSales), purchases: a.purchases.plus(r.purchases), expenses: a.expenses.plus(r.expenses) });
      }
      const pendingAll = [...m.values()].reduce((x, a) => x.plus(a.pending), ZERO);
      return {
        title: `Monthly summary ${fmtDate(p.from)} to ${fmtDate(p.to)}`,
        columns: [
          { key: "month", label: "Month", kind: "text" },
          { key: "rs", label: "Retail sales", kind: "money" },
          { key: "ws", label: "Wholesale sales", kind: "money" },
          { key: "sales", label: "Total sales", kind: "money" },
          { key: "cost", label: "Cost entered", kind: "money" },
          { key: "profit", label: "Gross profit", kind: "money" },
          { key: "margin", label: "Margin %", kind: "pct" },
          { key: "markup", label: "Markup %", kind: "pct" },
          { key: "pending", label: "Cost pending sales", kind: "money" },
          { key: "expenses", label: "Expenses", kind: "money" },
          { key: "net", label: "Net profit", kind: "money" },
          { key: "purchases", label: "Purchases", kind: "money" },
        ],
        rows: [...m.entries()].sort().reverse().map(([k, a]) => ({ month: k, ...a, pending: a.pending.isZero() ? null : a.pending, margin: pct(marginPct(a.profit, a.costed)), markup: pct(markupPct(a.profit, a.cost)), net: a.profit.minus(a.expenses) })),
        note: pendingAll.isZero() ? undefined : incompleteNote(pendingAll),
      };
    }
    case "products": {
      await ensureStock();
      const gf = p.group ? Prisma.sql`AND pr."groupId" = ${p.group}` : Prisma.empty;
      const agg = await db.$queryRaw<{ product: string; grp: string | null; inQty: Prisma.Decimal; inValue: Prisma.Decimal; soldQty: Prisma.Decimal; sales: Prisma.Decimal; cost: Prisma.Decimal }[]>`
        SELECT pr."name" AS product, g."name" AS grp, SUM(s."inQty") AS "inQty", SUM(s."inValue") AS "inValue", SUM(s."soldQty") AS "soldQty", SUM(s."sales") AS sales, SUM(s."costOfSales") AS cost
        FROM "StockDay" s JOIN "Product" pr ON pr."id" = s."productId" LEFT JOIN "ProductGroup" g ON g."id" = pr."groupId"
        WHERE s."date" BETWEEN ${p.from}::date AND ${p.to}::date ${gf}
        GROUP BY pr."name", g."name" HAVING SUM(s."soldQty") <> 0 OR SUM(s."inQty") <> 0`;
      const rows = agg
        .map((x) => {
          const sales = D(x.sales), cost = D(x.cost), profit = sales.minus(cost);
          return { product: x.product, group: x.grp ?? "", purchasedQty: D(x.inQty), purchased: D(x.inValue), soldQty: D(x.soldQty), sales, cost, profit, margin: pct(marginPct(profit, sales)), markup: pct(markupPct(profit, cost)) };
        })
        .sort((a, b) => b.profit.cmp(a.profit));
      const t = (k: "sales" | "cost" | "profit" | "purchased") => rows.reduce((a, r) => a.plus(r[k]), ZERO);
      return {
        title: `Profit by item ${fmtDate(p.from)} to ${fmtDate(p.to)}`,
        columns: [
          { key: "product", label: "Item" }, { key: "group", label: "Group" },
          { key: "purchasedQty", label: "Bought qty", kind: "qty" }, { key: "purchased", label: "Bought ₹", kind: "money" },
          { key: "soldQty", label: "Sold qty", kind: "qty" }, { key: "sales", label: "Sales", kind: "money" }, { key: "cost", label: "Cost", kind: "money" },
          { key: "profit", label: "Profit", kind: "money" }, { key: "margin", label: "Margin %", kind: "pct" }, { key: "markup", label: "Markup %", kind: "pct" },
        ],
        rows,
        total: { product: "Total", purchased: t("purchased"), sales: t("sales"), cost: t("cost"), profit: t("profit"), margin: pct(marginPct(t("profit"), t("sales"))) },
      };
    }
    case "stock": {
      const rows = (await stockPosition(p.to, undefined, { groupId: p.group })).filter((r) => !r.qty.isZero() || r.product.active);
      return {
        title: `Stock as at ${fmtDate(p.to)}`,
        columns: [{ key: "product", label: "Product" }, { key: "group", label: "Group" }, { key: "unit", label: "Unit" }, { key: "qty", label: "Qty", kind: "qty" }, { key: "avg", label: "Avg cost", kind: "money" }, { key: "value", label: "Value", kind: "money" }, { key: "flag", label: "" }],
        rows: rows.map((r) => ({ product: r.product.name, group: r.product.group?.name ?? "", unit: r.product.unit, qty: r.qty, avg: r.avgCost, value: r.value, flag: r.negative ? "Below zero" : r.low ? "Low" : "" })),
        total: { product: "Total", value: rows.reduce((a, r) => a.plus(r.value), ZERO) },
      };
    }
    case "outstanding":
    case "receivable":
    case "payable": {
      // As at the "To" date. To receive and To pay are kept apart per party (see ledger.ts).
      const match = partyMatch(p.q);
      const all = (await partyBalances(undefined, { upTo: p.to })).filter((r) => match(r.party.name, r.party.phone));
      const rows = key === "receivable" ? all.filter((r) => r.receive.gt(0)).sort((x, y) => y.receive.cmp(x.receive)) : key === "payable" ? all.filter((r) => r.pay.gt(0)).sort((x, y) => y.pay.cmp(x.pay)) : all.filter((r) => r.receive.gt(0) || r.pay.gt(0)).sort((x, y) => y.receive.plus(y.pay).cmp(x.receive.plus(x.pay)));
      const data = balanceRows(rows);
      const columns: Col[] = [
        { key: "name", label: "Party" },
        { key: "phone", label: "Phone" },
        ...(key !== "payable" ? [{ key: "receive", label: "Receivable (In)", kind: "money" as const }] : []),
        ...(key !== "receivable" ? [{ key: "pay", label: "Payable (Out)", kind: "money" as const }] : []),
        ...(key === "outstanding" ? [{ key: "net", label: "Net (+ receivable, − payable)", kind: "money" as const }] : []),
        { key: "last", label: "Last activity", kind: "date" },
      ];
      const receive = sumOf(data, (r) => r.receive), pay = sumOf(data, (r) => r.pay);
      return {
        title: `${key === "receivable" ? "Receivables" : key === "payable" ? "Payables" : "Party outstanding"} as at ${fmtDate(p.to)}`,
        columns,
        rows: data,
        total: { name: `Total (${data.length})`, receive, pay, net: receive.minus(pay) },
      };
    }
    case "partysales":
    case "partypurchases": {
      const type = key === "partysales" ? "SALE" : "PURCHASE";
      type R = { pid: number | null; name: string | null; phone: string | null; n: bigint; amount: Prisma.Decimal; paid: Prisma.Decimal };
      const [raw, credits] = await Promise.all([
        db.$queryRaw<R[]>`
          SELECT v."partyId" AS pid, pa."name", pa."phone", COUNT(*) AS n, SUM(v."amount") AS amount, SUM(v."paidAmount") AS paid
          FROM "Voucher" v LEFT JOIN "Party" pa ON pa."id" = v."partyId"
          WHERE v."type" = ${type}::"VoucherType" AND v."status" = 'ACTIVE' AND v."date" BETWEEN ${p.from}::date AND ${p.to}::date
          GROUP BY v."partyId", pa."name", pa."phone"`,
        type === "SALE"
          ? db.$queryRaw<R[]>`
          SELECT c."partyId" AS pid, pa."name", pa."phone", COUNT(*) AS n, SUM(c."amount") AS amount, 0::numeric AS paid
          FROM "DayCredit" c JOIN "DayClosing" d ON d."id" = c."dayClosingId" JOIN "Party" pa ON pa."id" = c."partyId"
          WHERE d."date" BETWEEN ${p.from}::date AND ${p.to}::date GROUP BY c."partyId", pa."name", pa."phone"`
          : Promise.resolve([] as R[]),
      ]);
      const by = new Map<string, { name: string; phone: string; n: number; amount: Decimal; paid: Decimal }>();
      for (const r of [...raw, ...credits]) {
        const k = String(r.pid ?? "none");
        const x = by.get(k) ?? { name: r.pid ? r.name ?? "-" : type === "SALE" ? "Walk-in (no party)" : "No party", phone: r.phone ?? "", n: 0, amount: ZERO, paid: ZERO };
        x.n += Number(r.n);
        x.amount = x.amount.plus(D(r.amount));
        x.paid = x.paid.plus(D(r.paid));
        by.set(k, x);
      }
      const match = partyMatch(p.q);
      const rows = [...by.values()].filter((r) => match(r.name, r.phone)).sort((x, y) => y.amount.cmp(x.amount)).map((r) => ({ ...r, credit: r.amount.minus(r.paid) }));
      return {
        title: `Party-wise ${type === "SALE" ? "sales" : "purchases"} ${fmtDate(p.from)} to ${fmtDate(p.to)}`,
        columns: [
          { key: "name", label: "Party" },
          { key: "phone", label: "Phone" },
          { key: "n", label: "Entries", kind: "qty" },
          { key: "amount", label: type === "SALE" ? "Sales value" : "Purchase value", kind: "money" },
          { key: "paid", label: type === "SALE" ? "Received at sale" : "Paid with purchase", kind: "money" },
          { key: "credit", label: "On credit", kind: "money" },
        ],
        rows,
        total: { name: "Total", amount: sumOf(rows, (r) => r.amount), paid: sumOf(rows, (r) => r.paid), credit: sumOf(rows, (r) => r.credit) },
      };
    }
    case "partyreceipts":
    case "partypayments": {
      const type = key === "partyreceipts" ? "RECEIPT" : "PAYMENT";
      const raw = await db.$queryRaw<MoneyByParty[]>`
        SELECT v."partyId" AS pid, pa."name", pa."phone", COUNT(*) AS n, SUM(v."amount") AS amount,
          SUM(CASE WHEN a."type" = 'CASH' THEN v."amount" ELSE 0 END) AS cash, SUM(CASE WHEN a."type" <> 'CASH' THEN v."amount" ELSE 0 END) AS bank
        FROM "Voucher" v LEFT JOIN "Party" pa ON pa."id" = v."partyId" LEFT JOIN "Account" a ON a."id" = v."accountId"
        WHERE v."type" = ${type}::"VoucherType" AND v."status" = 'ACTIVE' AND v."date" BETWEEN ${p.from}::date AND ${p.to}::date
        GROUP BY v."partyId", pa."name", pa."phone" ORDER BY SUM(v."amount") DESC`;
      const match = partyMatch(p.q);
      const rows = raw.filter((r) => match(r.name, r.phone)).map((r) => ({ name: r.name ?? "-", phone: r.phone ?? "", n: Number(r.n), cash: D(r.cash), bank: D(r.bank), amount: D(r.amount) }));
      return {
        title: `${type === "RECEIPT" ? "Receipts" : "Payments"} by party ${fmtDate(p.from)} to ${fmtDate(p.to)}`,
        columns: [
          { key: "name", label: "Party" },
          { key: "phone", label: "Phone" },
          { key: "n", label: "Entries", kind: "qty" },
          { key: "cash", label: "Cash", kind: "money" },
          { key: "bank", label: "Bank / UPI", kind: "money" },
          { key: "amount", label: type === "RECEIPT" ? "Total received" : "Total paid", kind: "money" },
        ],
        rows,
        total: { name: "Total", cash: sumOf(rows, (r) => r.cash), bank: sumOf(rows, (r) => r.bank), amount: sumOf(rows, (r) => r.amount) },
      };
    }
    // Each invoice of a party with the receipts settled against it and what is still due
    case "invoices": {
      const match = partyMatch(p.q);
      const phones = p.q ? new Map((await db.party.findMany({ select: { id: true, phone: true } })).map((x) => [x.id, x.phone])) : null;
      const list = (await invoiceDues(db, { from: p.from, to: p.to })).filter((r) => r.partyId !== null && match(r.party, phones?.get(r.partyId)));
      const by = await settledOn(db, list.map((r) => r.id));
      const show = !!p.q;
      const parties = new Set(list.map((r) => r.partyId));
      const onAccount = sumOf((await unsettledReceipts(db)).filter((r) => !show || parties.has(r.partyId)), (r) => r.left);
      const rows = list.map((r) => {
        const got = by.get(r.id) ?? [];
        return {
          _vid: r.id, date: r.date, number: r.number, party: r.party ?? "", amount: r.amount, atSale: r.atSale, later: r.settled,
          receipts: [...got.map((g) => `${g.number} · ${fmtDate(g.date)} · ${fmtMoney(g.amount)} ${g.account}`), ...(r.closedOn ? [`Marked as received ${fmtDate(r.closedOn)}`] : [])].join("; "),
          closed: r.closed.isZero() ? null : r.closed,
          returned: r.returned.isZero() ? null : r.returned, due: r.due, status: r.due.isZero() ? (r.closed.gt(0) ? "Closed" : "Paid") : r.atSale.plus(r.settled).plus(r.closed).gt(0) ? "Part paid" : "Unpaid",
        };
      });
      const t = (k: "amount" | "atSale" | "later" | "closed" | "returned" | "due") => sumOf(rows, (r) => r[k]);
      return {
        title: `Invoice-wise receipts, invoices of ${fmtDate(p.from)} to ${fmtDate(p.to)}`,
        columns: [
          { key: "date", label: "Date", kind: "date" },
          { key: "number", label: "Invoice" },
          { key: "party", label: "Party" },
          { key: "amount", label: "Invoice total", kind: "money" },
          { key: "atSale", label: "Received at sale", kind: "money" },
          { key: "later", label: "Received later", kind: "money" },
          // only when some were marked as received without a receipt
          ...(t("closed").gt(0) ? [{ key: "closed", label: "Marked as received", kind: "money" as const }] : []),
          { key: "returned", label: "Returned", kind: "money" },
          { key: "due", label: "Still due", kind: "money" },
          { key: "status", label: "Status" },
          { key: "receipts", label: "Receipts" },
        ],
        rows,
        total: { number: "Total", amount: t("amount"), atSale: t("atSale"), later: t("later"), closed: t("closed"), returned: t("returned"), due: t("due") },
        summary: [
          { label: "Invoices", value: String(rows.length) },
          { label: "Still due on them", value: fmtMoney(t("due")), tone: t("due").gt(0) ? "bad" : "good" },
          { label: "Receipts on account, all dates (not against an invoice)", value: fmtMoney(onAccount), tone: onAccount.gt(0) ? "warn" : undefined },
        ],
      };
    }
    // Parties who buy on credit: how fast they pay, best first (see pay-record.ts)
    case "payrecord": {
      const match = partyMatch(p.q);
      const [found, lim] = await Promise.all([payRecords({ from: p.from, to: p.to }), payLimits()]);
      const all = found.filter((r) => match(r.name, r.phone));
      const list = all.filter((r) => inPayShow(r.rating, p.pays));
      const n = (...k: string[]) => String(all.filter((r) => k.includes(r.rating)).length);
      return {
        title: `${p.pays ? `${PAY_SHOW[p.pays]}: credit` : "Credit"} bills of ${fmtDate(p.from)} to ${fmtDate(p.to)}, fast = within ${lim.fast} days, on time = within ${lim.onTime} days`,
        columns: [
          { key: "name", label: "Party" },
          { key: "phone", label: "Phone" },
          { key: "rating", label: "Payment history" },
          { key: "bills", label: "Credit bills", kind: "qty" },
          { key: "onTime", label: "Paid on time" },
          { key: "avgDays", label: "Avg days to pay", kind: "qty" },
          { key: "credit", label: "Sold on credit", kind: "money" },
          { key: "overdue", label: "Overdue now", kind: "money" },
          { key: "owes", label: "Owes now", kind: "money" },
          { key: "lastPaid", label: "Last paid", kind: "date" },
        ],
        rows: list.map((r) => ({ _pid: r.partyId, _rating: r.rating, name: r.name, phone: r.phone ?? "", rating: PAY_RATINGS[r.rating], bills: r.bills, onTime: r.counted ? `${r.onTime} of ${r.counted}` : "", avgDays: r.avgDays, credit: r.credit, overdue: r.overdue.isZero() ? null : r.overdue, owes: r.owes.isZero() ? null : r.owes, lastPaid: r.lastPaid })),
        total: { name: `Total (${list.length})`, credit: sumOf(list, (r) => r.credit), overdue: sumOf(list, (r) => r.overdue), owes: sumOf(list, (r) => r.owes) },
        summary: all.length
          ? [
              { label: "Pay fast", value: n("FAST"), tone: "good" },
              { label: "Pay on time", value: n("GOOD"), tone: "good" },
              { label: "Sometimes late", value: n("MIXED") },
              { label: "Pay late", value: n("LATE"), tone: "bad" },
              { label: "Too early to say", value: n("NEW") },
              { label: "Overdue now", value: fmtMoney(sumOf(all, (r) => r.overdue)), tone: "bad" },
            ]
          : undefined,
      };
    }
    case "register": {
      const raw = await salesRegister(p.from, p.to, { channel: p.channel, groupId: p.group });
      const rows = raw.map((r) => {
        const sales = D(r.sales), cost = r.cost === null ? null : D(r.cost), profit = cost === null ? null : sales.minus(cost);
        return { date: fromDate(r.date), channel: r.channel === "WHOLESALE" ? "Wholesale" : "Retail", number: r.number ?? "", customer: r.customer ?? "", group: r.grp ?? "No group", item: r.item ?? "", qty: r.qty === null ? null : D(r.qty), unit: r.unit ?? "", rate: r.rate === null ? null : D(r.rate), narration: r.narration ?? "", sales, cost, profit, margin: profit === null ? null : pct(marginPct(profit, sales)) };
      });
      const ts = rows.reduce((a, r) => a.plus(r.sales), ZERO), tc = rows.reduce((a, r) => a.plus(r.cost ?? ZERO), ZERO);
      // profit and margin only over the lines with a cost entered
      const tcs = rows.reduce((a, r) => (r.cost === null ? a : a.plus(r.sales)), ZERO), tpend = ts.minus(tcs);
      return {
        title: `Sales register${p.channel ? (p.channel === "RETAIL" ? " (retail)" : " (wholesale)") : ""} ${fmtDate(p.from)} to ${fmtDate(p.to)}`,
        columns: [
          { key: "date", label: "Date", kind: "date" },
          { key: "channel", label: "Type" },
          { key: "number", label: "No." },
          { key: "customer", label: "Customer" },
          { key: "group", label: "Group" },
          { key: "item", label: "Item" },
          { key: "qty", label: "Qty", kind: "qty" },
          { key: "unit", label: "Unit" },
          { key: "rate", label: "Price", kind: "money" },
          { key: "narration", label: "Narration" },
          { key: "sales", label: "Total", kind: "money" },
          { key: "cost", label: "Cost", kind: "money" },
          { key: "profit", label: "Gross profit", kind: "money" },
          { key: "margin", label: "Margin %", kind: "pct" },
        ],
        rows,
        total: { date: null, narration: "Total", sales: ts, cost: tc, profit: tcs.minus(tc), margin: pct(marginPct(tcs.minus(tc), tcs)) },
        note: tpend.isZero() ? undefined : incompleteNote(tpend),
      };
    }
    case "customers": {
      type R = { pid: number | null; name: string | null; n: bigint; sales: Prisma.Decimal; freight: Prisma.Decimal; received: Prisma.Decimal; cost: Prisma.Decimal | null; costed: Prisma.Decimal | null };
      const raw = await db.$queryRaw<R[]>`
        SELECT v."partyId" AS pid, pa."name", COUNT(*) AS n, SUM(v."amount" - v."freight") AS sales, SUM(v."freight") AS freight, SUM(v."paidAmount") AS received,
          SUM(COALESCE((SELECT SUM(l."cost") FROM "SaleValueLine" l WHERE l."voucherId" = v."id" AND l."costEntered"), 0) + COALESCE((SELECT SUM(l."enteredCost") FROM "VoucherLine" l WHERE l."voucherId" = v."id"), 0)) AS cost,
          SUM(COALESCE((SELECT SUM(l."sales") FROM "SaleValueLine" l WHERE l."voucherId" = v."id" AND l."costEntered"), 0) + COALESCE((SELECT SUM(l."amount") FROM "VoucherLine" l WHERE l."voucherId" = v."id" AND l."enteredCost" IS NOT NULL), 0)) AS costed
        FROM "Voucher" v LEFT JOIN "Party" pa ON pa."id" = v."partyId"
        WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."channel" = 'WHOLESALE' AND v."date" BETWEEN ${p.from}::date AND ${p.to}::date
        GROUP BY v."partyId", pa."name" ORDER BY SUM(v."amount") DESC`;
      const bal = new Map((await partyBalances()).map((b) => [b.party.id, b.balance]));
      const match = partyMatch(p.q);
      const rows = raw.filter((r) => match(r.name)).map((r) => {
        const sales = D(r.sales), cost = D(r.cost ?? 0), costed = D(r.costed ?? 0), profit = costed.minus(cost), received = D(r.received);
        return { customer: r.name ?? "-", invoices: Number(r.n), sales, costed, cost, profit, margin: pct(marginPct(profit, costed)), pending: sales.minus(costed).isZero() ? null : sales.minus(costed), received, outstanding: sales.plus(D(r.freight)).minus(received), balance: r.pid ? bal.get(r.pid) ?? null : null };
      });
      const t = (k: "sales" | "costed" | "cost" | "profit" | "received" | "outstanding") => rows.reduce((a, r) => a.plus(r[k]), ZERO);
      const tPend = t("sales").minus(t("costed"));
      return {
        title: `Party-wise wholesale profit ${fmtDate(p.from)} to ${fmtDate(p.to)}`,
        columns: [
          { key: "customer", label: "Party" },
          { key: "invoices", label: "Sales", kind: "qty" },
          { key: "sales", label: "Sales value", kind: "money" },
          { key: "cost", label: "Cost entered", kind: "money" },
          { key: "profit", label: "Gross profit", kind: "money" },
          { key: "margin", label: "Margin %", kind: "pct" },
          { key: "pending", label: "Cost pending sales", kind: "money" },
          { key: "received", label: "Received at sale", kind: "money" },
          { key: "outstanding", label: "Credit from these sales", kind: "money" },
          { key: "balance", label: "Net balance now (+ receivable)", kind: "money" },
        ],
        rows,
        total: { customer: "Total", sales: t("sales"), cost: t("cost"), profit: t("profit"), margin: pct(marginPct(t("profit"), t("costed"))), pending: tPend.isZero() ? null : tPend, received: t("received"), outstanding: t("outstanding") },
        note: tPend.isZero() ? undefined : incompleteNote(tPend),
      };
    }
    case "profit": {
      const by = p.by ?? "sale";
      const lines = await profitLines(p.from, p.to, { channel: p.channel, partyId: p.party, item: p.itemQ, cost: p.cost });
      const tot = profitTotals(lines);
      const nums = (t: ProfitTotals) => ({ sales: t.totalSales, cost: t.costedSales.isZero() ? null : t.totalCost, profit: t.costedSales.isZero() ? null : t.grossProfit, margin: t.marginPct === null ? null : pct(t.marginPct), pending: t.pendingSales.isZero() ? null : t.pendingSales });
      const money4 = [
        { key: "sales", label: "Sales", kind: "money" as const },
        { key: "cost", label: "Cost entered", kind: "money" as const },
        { key: "profit", label: "Gross profit", kind: "money" as const },
        { key: "margin", label: "Margin %", kind: "pct" as const },
        { key: "pending", label: "Cost pending sales", kind: "money" as const },
      ];
      const filt = [p.channel ? (p.channel === "RETAIL" ? "retail" : "wholesale") : "", p.cost ? COST_FILTERS[p.cost].toLowerCase() : "", p.itemQ ? `item "${p.itemQ}"` : ""].filter(Boolean).join(", ");
      const title = `Sales profit, ${PROFIT_VIEWS[by].toLowerCase()}${filt ? ` (${filt})` : ""} ${fmtDate(p.from)} to ${fmtDate(p.to)}`;
      let columns: Col[], rows: Report["rows"], total: Report["total"];
      if (by === "item") {
        columns = [{ key: "item", label: "Item" }, { key: "group", label: "Group" }, { key: "qty", label: "Qty", kind: "qty" }, { key: "unit", label: "Unit" }, ...money4];
        rows = profitByItem(lines).map((r) => ({ item: r.label, group: r.extra.group, qty: r.extra.qty, unit: r.extra.unit, ...nums(r) }));
        total = { item: "Total", ...nums(tot) };
      } else if (by === "party") {
        columns = [{ key: "party", label: "Party" }, { key: "n", label: "Sales", kind: "qty" }, ...money4, { key: "status", label: "Cost" }];
        rows = profitByParty(lines).map((r) => ({ party: r.label, n: r.salesWithCost + r.salesPending, ...nums(r), status: r.complete ? "Entered" : r.costedSales.isZero() ? "Pending" : `Pending on ${r.salesPending} of ${r.salesWithCost + r.salesPending}` }));
        total = { party: "Total", n: tot.salesWithCost + tot.salesPending, ...nums(tot) };
      } else {
        columns = [{ key: "date", label: "Date", kind: "date" }, { key: "number", label: "No." }, { key: "channel", label: "Type" }, { key: "party", label: "Party" }, { key: "items", label: "Items" }, ...money4, { key: "status", label: "Cost" }];
        rows = profitBySale(lines).map((r) => ({ date: r.extra.date, number: r.label, _vid: r.extra.vid, channel: r.extra.channel, party: r.extra.party, items: r.extra.items, ...nums(r), status: r.complete ? "Entered" : r.costedSales.isZero() ? "Pending" : `Pending on ${r.pendingLines} of ${r.lines} lines` }));
        total = { date: null, items: "Total", ...nums(tot) };
      }
      return { title, columns, rows, total, ...profitSummary(tot) };
    }
    case "expenses": {
      const g = await db.voucher.groupBy({ by: ["expenseCategoryId"], where: { type: "EXPENSE", status: "ACTIVE", date: { gte: new Date(p.from + "T00:00:00Z"), lte: new Date(p.to + "T00:00:00Z") } }, _sum: { amount: true }, _count: true });
      const cats = Object.fromEntries((await db.expenseCategory.findMany()).map((c) => [c.id, c.name]));
      const rows = g.map((x) => ({ category: cats[x.expenseCategoryId ?? 0] ?? "-", count: x._count, amount: D(x._sum.amount) })).sort((a, b) => b.amount.cmp(a.amount));
      return {
        title: `Expenses ${fmtDate(p.from)} to ${fmtDate(p.to)}`,
        columns: [{ key: "category", label: "Category" }, { key: "count", label: "Entries", kind: "qty" }, { key: "amount", label: "Amount", kind: "money" }],
        rows,
        total: { category: "Total", amount: rows.reduce((a, r) => a.plus(r.amount), ZERO) },
      };
    }
    case "statement":
    case "ledger": {
      if (!p.party) throw new Error("Choose a party to see its ledger.");
      const range = key === "ledger" ? { from: p.from, to: p.to } : { from: p.stFrom, to: p.stTo };
      const s = await partyStatement(p.party, undefined, { ...range, kind: p.kind });
      return {
        title: `Ledger: ${s.party.name}${range.from || range.to ? ` ${range.from ? fmtDate(range.from) : "start"} to ${range.to ? fmtDate(range.to) : "today"}` : ""}${p.kind ? ` (${LEDGER_KINDS[p.kind]}s only)` : ""}`,
        columns: [{ key: "date", label: "Date", kind: "date" }, { key: "ref", label: "Transaction no." }, { key: "type", label: "Type" }, { key: "text", label: "Description" }, { key: "debit", label: "Debit (Out)", kind: "money" }, { key: "credit", label: "Credit (In)", kind: "money" }, { key: "balance", label: "Running balance (+ Dr / − Cr)", kind: "money" }],
        rows: [
          { date: null, ref: "", type: "", text: range.from ? "Balance brought forward" : "Opening balance", debit: null, credit: null, balance: s.broughtForward },
          ...s.rows.filter((r) => !r.cancelled).map((r) => ({ date: r.date, ref: r.ref, type: LEDGER_KINDS[r.kind], text: r.text, debit: r.debit.isZero() ? null : r.debit, credit: r.credit.isZero() ? null : r.credit, balance: r.balance })),
        ],
        total: { date: null, text: "Total", debit: s.totalDebit, credit: s.totalCredit, balance: s.endBalance },
      };
    }
    case "account": {
      const b = await accountBook(p.account!, p.from, p.to);
      return {
        title: `${b.account.name} ${fmtDate(p.from)} to ${fmtDate(p.to)}`,
        columns: [{ key: "date", label: "Date", kind: "date" }, { key: "ref", label: "Ref" }, { key: "text", label: "Details" }, { key: "inAmt", label: "In", kind: "money" }, { key: "outAmt", label: "Out", kind: "money" }, { key: "balance", label: "Balance", kind: "money" }],
        rows: [{ date: null, ref: "", text: "Opening", inAmt: null, outAmt: null, balance: b.opening }, ...b.rows.map((r) => ({ ...r, inAmt: r.inAmt.isZero() ? null : r.inAmt, outAmt: r.outAmt.isZero() ? null : r.outAmt }))],
      };
    }
  }
  throw new Error("Unknown report");
}


/** Warning shown when some sales in the report have no cost entered. */
export function incompleteNote(pending: Decimal) {
  return `Profit is incomplete: ${fmtMoney(pending)} of sales have no cost entered (Cost pending). Gross profit and margin % are for the sales with cost entered only.`;
}

/** Headline figures of the Sales profit report (also used by the PDF and Excel export). */
export function profitSummary(t: ProfitTotals): Pick<Report, "summary" | "note"> {
  return {
    summary: [
      { label: "Total sales", value: fmtMoney(t.totalSales) },
      { label: "Total cost entered", value: t.costedSales.isZero() ? "–" : fmtMoney(t.totalCost) },
      { label: "Gross profit", value: t.costedSales.isZero() ? "–" : fmtMoney(t.grossProfit), tone: t.grossProfit.isNegative() ? "bad" : "good" },
      { label: "Gross profit margin", value: t.marginPct === null ? "–" : t.marginPct.toFixed(1) + "%" },
      { label: "Sales with cost entered", value: `${t.salesWithCost} · ${fmtMoney(t.costedSales)}` },
      { label: "Sales pending cost entry", value: `${t.salesPending} · ${fmtMoney(t.pendingSales)}`, tone: t.salesPending ? "warn" : undefined },
    ],
    note: t.complete ? undefined : incompleteNote(t.pendingSales),
  };
}
