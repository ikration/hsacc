// Report tables shared by the Reports screen and the Excel export, so both always agree.
import { db } from "./db";
import { dailySummary, stockPosition, partyBalances, partyStatement, accountBook, LEDGER_KINDS, type LedgerKind, type PartyBalance } from "./ledger";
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
  daily: "Daily sales & profit",
  monthly: "Monthly summary",
  products: "Profit by item",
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
  customers: "Party-wise wholesale profit",
} as const;
/** Reports about parties: they take a search box (name or mobile). */
export const PARTY_REPORTS = ["outstanding", "receivable", "payable", "partysales", "partypurchases", "partyreceipts", "partypayments", "customers"];
export type ReportKey = keyof typeof REPORTS;

export type ReportParams = { from: string; to: string; party?: number; account?: number; group?: number; item?: number; period?: Period; channel?: "RETAIL" | "WHOLESALE"; q?: string; kind?: LedgerKind | "";
  /** party statement only: the dates actually chosen (none = the whole history) */
  stFrom?: string; stTo?: string };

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
        ...(key !== "payable" ? [{ key: "receive", label: "To receive", kind: "money" as const }] : []),
        ...(key !== "receivable" ? [{ key: "pay", label: "To pay", kind: "money" as const }] : []),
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
      const match = partyMatch(p.q);
      const rows = raw.filter((r) => match(r.name)).map((r) => {
        const sales = D(r.sales), cost = D(r.cost ?? 0), profit = sales.minus(cost), received = D(r.received);
        return { customer: r.name ?? "-", invoices: Number(r.n), sales, cost, profit, margin: pct(marginPct(profit, sales)), received, outstanding: sales.minus(received), balance: r.pid ? bal.get(r.pid) ?? null : null };
      });
      const t = (k: "sales" | "cost" | "profit" | "received" | "outstanding") => rows.reduce((a, r) => a.plus(r[k]), ZERO);
      return {
        title: `Party-wise wholesale profit ${fmtDate(p.from)} to ${fmtDate(p.to)}`,
        columns: [
          { key: "customer", label: "Party" },
          { key: "invoices", label: "Sales", kind: "qty" },
          { key: "sales", label: "Sales value", kind: "money" },
          { key: "cost", label: "Cost", kind: "money" },
          { key: "profit", label: "Gross profit", kind: "money" },
          { key: "margin", label: "Margin %", kind: "pct" },
          { key: "received", label: "Received at sale", kind: "money" },
          { key: "outstanding", label: "Credit from these sales", kind: "money" },
          { key: "balance", label: "Net balance now (+ receivable)", kind: "money" },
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
