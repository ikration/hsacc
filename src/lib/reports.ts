// Report tables shared by the Reports screen and the Excel export, so both always agree.
import { db } from "./db";
import { dailySummary, stockPosition, partyBalances, partyStatement, accountBook } from "./ledger";
import { groupReport, type Period } from "./group-reports";
import { salesRegister } from "./register";
import { ensureStock } from "./stock";
import { Prisma } from "@prisma/client";
import { D, Decimal, ZERO } from "./num";
import { marginPct, markupPct } from "./costing";
import { fmtDate, fromDate } from "./dates";

export type Col = { key: string; label: string; kind?: "money" | "qty" | "pct" | "text" | "date" };
export type Report = { title: string; columns: Col[]; rows: Record<string, string | number | boolean | Decimal | null>[]; total?: Record<string, string | number | Decimal | null> };

const pct = (v: Decimal | null) => (v === null ? null : v.toDecimalPlaces(1));

export const REPORTS = {
  groups: "Group-wise",
  register: "Sales register",
  customers: "Customer-wise wholesale",
  daily: "Daily sales & profit",
  monthly: "Monthly summary",
  products: "Profit by item",
  stock: "Stock & valuation",
  outstanding: "Outstanding balances",
  expenses: "Expenses by category",
} as const;
export type ReportKey = keyof typeof REPORTS;

export type ReportParams = { from: string; to: string; party?: number; account?: number; group?: number; item?: number; period?: Period; channel?: "RETAIL" | "WHOLESALE" };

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
          { key: "wholesaleSales", label: "Wholesale sales", kind: "money" },
          { key: "wholesaleProfit", label: "Wholesale profit", kind: "money" },
          { key: "sales", label: "Total sales", kind: "money" },
          { key: "profit", label: "Gross profit", kind: "money" },
          { key: "margin", label: "Margin %", kind: "pct" },
          { key: "purchases", label: "Purchases", kind: "money" },
          { key: "expenses", label: "Expenses", kind: "money" },
          { key: "status", label: "Day", kind: "text" },
        ],
        rows: rows.map((r) => ({ ...r, margin: pct(marginPct(r.profit, r.sales)), status: r.holiday ? "Leave" : r.status === "CLOSED" ? "Closed" : r.status === "OPEN" ? "Open" : "" })),
        total: { date: "Total", retailSales: t("retailSales"), retailProfit: t("retailProfit"), wholesaleSales: t("wholesaleSales"), wholesaleProfit: t("wholesaleProfit"), sales: t("sales"), profit: t("profit"), margin: pct(marginPct(t("profit"), t("sales"))), purchases: t("purchases"), expenses: t("expenses") },
      };
    }
    case "monthly": {
      const rows = await dailySummary(p.from, p.to);
      const m = new Map<string, { sales: Decimal; cost: Decimal; profit: Decimal; rs: Decimal; ws: Decimal; purchases: Decimal; expenses: Decimal }>();
      for (const r of rows) {
        const k = r.date.slice(0, 7);
        const a = m.get(k) ?? { sales: ZERO, cost: ZERO, profit: ZERO, rs: ZERO, ws: ZERO, purchases: ZERO, expenses: ZERO };
        m.set(k, { sales: a.sales.plus(r.sales), cost: a.cost.plus(r.cost), profit: a.profit.plus(r.profit), rs: a.rs.plus(r.retailSales), ws: a.ws.plus(r.wholesaleSales), purchases: a.purchases.plus(r.purchases), expenses: a.expenses.plus(r.expenses) });
      }
      return {
        title: `Monthly summary ${fmtDate(p.from)} to ${fmtDate(p.to)}`,
        columns: [
          { key: "month", label: "Month", kind: "text" },
          { key: "rs", label: "Retail sales", kind: "money" },
          { key: "ws", label: "Wholesale sales", kind: "money" },
          { key: "sales", label: "Total sales", kind: "money" },
          { key: "cost", label: "Cost of sales", kind: "money" },
          { key: "profit", label: "Gross profit", kind: "money" },
          { key: "margin", label: "Margin %", kind: "pct" },
          { key: "markup", label: "Markup %", kind: "pct" },
          { key: "expenses", label: "Expenses", kind: "money" },
          { key: "net", label: "Net profit", kind: "money" },
          { key: "purchases", label: "Purchases", kind: "money" },
        ],
        rows: [...m.entries()].sort().reverse().map(([k, a]) => ({ month: k, ...a, margin: pct(marginPct(a.profit, a.sales)), markup: pct(markupPct(a.profit, a.cost)), net: a.profit.minus(a.expenses) })),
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
    case "outstanding": {
      const rows = (await partyBalances()).filter((r) => !r.balance.isZero()).sort((a, b) => b.balance.cmp(a.balance));
      return {
        title: "Outstanding balances",
        columns: [{ key: "name", label: "Party" }, { key: "type", label: "Type" }, { key: "town", label: "Town" }, { key: "receive", label: "To receive / advance", kind: "money" }, { key: "pay", label: "To pay", kind: "money" }, { key: "last", label: "Last activity", kind: "date" }],
        rows: rows.map((r) => ({ name: r.party.name, type: r.party.type, town: r.party.town ?? "", receive: r.balance.gt(0) ? r.balance : null, pay: r.balance.lt(0) ? r.balance.neg() : null, last: r.lastActivity })),
        total: { name: "Total", receive: rows.filter((r) => r.balance.gt(0)).reduce((a, r) => a.plus(r.balance), ZERO), pay: rows.filter((r) => r.balance.lt(0)).reduce((a, r) => a.plus(r.balance.neg()), ZERO) },
      };
    }
    case "register": {
      const raw = await salesRegister(p.from, p.to, { channel: p.channel, groupId: p.group });
      const rows = raw.map((r) => {
        const sales = D(r.sales), cost = r.cost === null ? null : D(r.cost), profit = cost === null ? null : sales.minus(cost);
        return { date: fromDate(r.date), channel: r.channel === "WHOLESALE" ? "Wholesale" : "Retail", number: r.number ?? "", customer: r.customer ?? "", group: r.grp ?? "No group", item: r.item ?? "", qty: r.qty === null ? null : D(r.qty), unit: r.unit ?? "", rate: r.rate === null ? null : D(r.rate), narration: r.narration ?? "", sales, cost, profit, margin: profit === null ? null : pct(marginPct(profit, sales)) };
      });
      const ts = rows.reduce((a, r) => a.plus(r.sales), ZERO), tc = rows.reduce((a, r) => a.plus(r.cost ?? ZERO), ZERO);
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
        total: { date: null, narration: "Total", sales: ts, cost: tc, profit: ts.minus(tc), margin: pct(marginPct(ts.minus(tc), ts)) },
      };
    }
    case "customers": {
      type R = { pid: number | null; name: string | null; n: bigint; sales: Prisma.Decimal; received: Prisma.Decimal; cost: Prisma.Decimal | null };
      const raw = await db.$queryRaw<R[]>`
        SELECT v."partyId" AS pid, pa."name", COUNT(*) AS n, SUM(v."amount") AS sales, SUM(v."paidAmount") AS received,
          SUM(COALESCE((SELECT SUM(l."cost") FROM "SaleValueLine" l WHERE l."voucherId" = v."id"), 0) + COALESCE((SELECT SUM(l."cost") FROM "VoucherLine" l WHERE l."voucherId" = v."id"), 0)) AS cost
        FROM "Voucher" v LEFT JOIN "Party" pa ON pa."id" = v."partyId"
        WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."channel" = 'WHOLESALE' AND v."date" BETWEEN ${p.from}::date AND ${p.to}::date
        GROUP BY v."partyId", pa."name" ORDER BY SUM(v."amount") DESC`;
      const bal = new Map((await partyBalances()).map((b) => [b.party.id, b.balance]));
      const rows = raw.map((r) => {
        const sales = D(r.sales), cost = D(r.cost ?? 0), profit = sales.minus(cost), received = D(r.received);
        return { customer: r.name ?? "-", invoices: Number(r.n), sales, cost, profit, margin: pct(marginPct(profit, sales)), received, outstanding: sales.minus(received), balance: r.pid ? bal.get(r.pid) ?? null : null };
      });
      const t = (k: "sales" | "cost" | "profit" | "received" | "outstanding") => rows.reduce((a, r) => a.plus(r[k]), ZERO);
      return {
        title: `Customer-wise wholesale ${fmtDate(p.from)} to ${fmtDate(p.to)}`,
        columns: [
          { key: "customer", label: "Customer" },
          { key: "invoices", label: "Sales", kind: "qty" },
          { key: "sales", label: "Sales value", kind: "money" },
          { key: "cost", label: "Cost", kind: "money" },
          { key: "profit", label: "Gross profit", kind: "money" },
          { key: "margin", label: "Margin %", kind: "pct" },
          { key: "received", label: "Received at sale", kind: "money" },
          { key: "outstanding", label: "Credit from these sales", kind: "money" },
          { key: "balance", label: "Balance now (all)", kind: "money" },
        ],
        rows,
        total: { customer: "Total", sales: t("sales"), cost: t("cost"), profit: t("profit"), margin: pct(marginPct(t("profit"), t("sales"))), received: t("received"), outstanding: t("outstanding") },
      };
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
    case "statement": {
      const s = await partyStatement(p.party!);
      return {
        title: `Statement: ${s.party.name}`,
        columns: [{ key: "date", label: "Date", kind: "date" }, { key: "ref", label: "Ref" }, { key: "text", label: "Details" }, { key: "in", label: "In (came in to shop)", kind: "money" }, { key: "out", label: "Out (went out from shop)", kind: "money" }, { key: "balance", label: "Balance (+ to receive, − to pay)", kind: "money" }],
        rows: [{ date: null, ref: "", text: "Opening balance", in: null, out: null, balance: s.opening }, ...s.rows.filter((r) => !r.cancelled).map((r) => ({ date: r.date, ref: r.ref, text: r.text, in: r.in.isZero() ? null : r.in, out: r.out.isZero() ? null : r.out, balance: r.balance }))],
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
