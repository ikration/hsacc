import { db } from "@/lib/db";
import { D, ZERO, type Decimal } from "@/lib/num";
import { isDateStr, toDate, todayStr } from "@/lib/dates";
import { dayEndKind } from "@/lib/day-end";
import { num, preflight, withUser } from "@/lib/mobile-api";

export const OPTIONS = preflight;

type Kind = "sales" | "purchases" | "in" | "out";
/** One entry behind a Home figure. open: a sale or purchase the app can open; others are shown only. */
type Line = { key: string; open: { kind: "sale" | "purchase"; id: number } | null; title: string; sub: string; amount: Decimal; tag?: string; extra?: { label: string; amount: Decimal } | null };
type Section = { title: string; lines: Line[] };

const chText = (c: string | null | undefined) => (c === "WHOLESALE" ? "Wholesale" : c === "RETAIL" ? "Retail" : "");
const cashOrBank = (t: string) => (t === "CASH" ? "Cash" : "Bank / UPI");

/**
 * The entries behind each "Today" figure on the app's Home: ?kind=sales|purchases|in|out&date=YYYY-MM-DD
 * (default today). Uses the same sources and rules as /api/mobile/summary (salesSummary, dailySummary),
 * so the total shown equals the figure on Home. Returns: sales and purchases show them as negative
 * lines (net figures); money in / out list refunds on their own, each on the side the money moved.
 */
export const GET = withUser(async (req) => {
  const u = new URL(req.url);
  const k = u.searchParams.get("kind");
  const kind: Kind = k === "purchases" || k === "in" || k === "out" ? k : "sales";
  const ds = u.searchParams.get("date");
  const date = isDateStr(ds) ? ds : todayStr();
  const day = toDate(date);

  let sections: Section[] = [];
  let profit: Decimal | null = null;
  let pending = ZERO;

  if (kind === "sales") {
    const [vouchers, closingLines, totals] = await Promise.all([
      // sales on invoices (item lines) and value-based sale lines, as dailySummary counts them
      db.voucher.findMany({
        where: { date: day, status: "ACTIVE", OR: [{ type: "SALE" }, { valueLines: { some: {} } }] },
        orderBy: { id: "desc" },
        select: { id: true, type: true, number: true, channel: true, note: true, isReturn: true, party: { select: { name: true } }, lines: { select: { amount: true, enteredCost: true } }, valueLines: { select: { sales: true, cost: true, costEntered: true } } },
      }),
      db.saleLine.findMany({ where: { dayClosing: { date: day } }, select: { channel: true, sales: true, cost: true, inputMode: true } }),
      db.dailySalesTotal.findMany({ where: { date: day }, orderBy: { id: "asc" }, select: { id: true, channel: true, sales: true, profit: true, note: true } }),
    ]);
    profit = ZERO;
    const lines: Line[] = [];
    for (const v of vouchers) {
      let sales = ZERO, costed = ZERO, cost = ZERO;
      for (const l of v.type === "SALE" ? v.lines : []) {
        sales = sales.plus(D(l.amount));
        if (l.enteredCost !== null) {
          costed = costed.plus(D(l.amount));
          cost = cost.plus(D(l.enteredCost));
        }
      }
      for (const l of v.valueLines) {
        sales = sales.plus(D(l.sales));
        if (l.costEntered) {
          costed = costed.plus(D(l.sales));
          cost = cost.plus(D(l.cost));
        }
      }
      if (sales.isZero()) continue;
      const p = costed.minus(cost);
      profit = profit.plus(p);
      pending = pending.plus(sales.minus(costed));
      const de = dayEndKind(v.note);
      const title = de ? (de === "WHOLESALE" ? "Wholesale day total" : "Retail day total") : (v.party?.name ?? "Walk-in customer");
      const parts = [v.number, chText(v.channel), costed.isZero() && !v.isReturn ? "Cost pending" : ""];
      // a sales return is negative: it takes its value off the day's sales
      lines.push({ key: `v${v.id}`, open: v.type === "SALE" ? { kind: "sale", id: v.id } : null, title, sub: parts.filter(Boolean).join(" · "), amount: sales, tag: v.isReturn ? "Return" : de ? "Day total" : undefined, extra: costed.isZero() ? null : { label: "Profit", amount: p } });
    }
    // portal day closing (item-wise), one line per channel
    for (const ch of ["RETAIL", "WHOLESALE"] as const) {
      const ls = closingLines.filter((l) => l.channel === ch);
      if (!ls.length) continue;
      const sales = ls.reduce((a, l) => a.plus(D(l.sales ?? 0)), ZERO);
      const costedLs = ls.filter((l) => l.inputMode !== "SALES");
      const costed = costedLs.reduce((a, l) => a.plus(D(l.sales ?? 0)), ZERO);
      const p = costed.minus(costedLs.reduce((a, l) => a.plus(D(l.cost ?? 0)), ZERO));
      profit = profit.plus(p);
      pending = pending.plus(sales.minus(costed));
      lines.push({ key: `dc${ch}`, open: null, title: `${chText(ch)} day closing`, sub: `${ls.length} item${ls.length === 1 ? "" : "s"} · from the portal`, amount: sales, tag: "Day total", extra: costed.isZero() ? null : { label: "Profit", amount: p } });
    }
    for (const t of totals) {
      profit = profit.plus(D(t.profit));
      lines.push({ key: `t${t.id}`, open: null, title: `${chText(t.channel)} day total`, sub: "Imported", amount: D(t.sales), tag: "Day total", extra: { label: "Profit", amount: D(t.profit) } });
    }
    sections = [{ title: "Sales", lines }];
  }

  if (kind === "purchases") {
    const vs = await db.voucher.findMany({ where: { type: "PURCHASE", status: "ACTIVE", date: day }, orderBy: { id: "desc" }, select: { id: true, number: true, billNo: true, amount: true, paidAmount: true, isReturn: true, party: { select: { name: true } } } });
    sections = [
      {
        title: "Purchases",
        // a purchase return is negative: it takes its value off the day's purchases
        lines: vs.map((v) => ({ key: `v${v.id}`, open: { kind: "purchase" as const, id: v.id }, title: v.party?.name ?? "No party", sub: [v.number, v.billNo ? `Bill ${v.billNo}` : ""].filter(Boolean).join(" · "), amount: D(v.amount), tag: v.isReturn ? "Return" : undefined, extra: v.isReturn ? { label: "Refund", amount: D(v.paidAmount).neg() } : { label: "Paid", amount: D(v.paidAmount) } })),
      },
    ];
  }

  if (kind === "in") {
    const [salePays, dayRecs, totals, receipts] = await Promise.all([
      db.voucherPayment.findMany({ where: { amount: { gt: 0 }, voucher: { type: "SALE", status: "ACTIVE", date: day } }, orderBy: { id: "desc" }, select: { id: true, amount: true, account: { select: { name: true, type: true } }, voucher: { select: { id: true, number: true, note: true, party: { select: { name: true } } } } } }),
      db.dayReceipt.findMany({ where: { dayClosing: { date: day } }, select: { id: true, amount: true, account: { select: { name: true, type: true } } } }),
      db.dailySalesTotal.findMany({ where: { date: day, accountId: { not: null } }, select: { id: true, channel: true, sales: true, account: { select: { name: true, type: true } } } }),
      db.voucher.findMany({ where: { type: "RECEIPT", status: "ACTIVE", date: day }, orderBy: { id: "desc" }, select: { id: true, number: true, amount: true, note: true, party: { select: { name: true } }, account: { select: { name: true } } } }),
    ]);
    const supRefunds = await db.voucher.findMany({ where: { type: "PURCHASE", isReturn: true, status: "ACTIVE", date: day, paidAmount: { lt: 0 } }, orderBy: { id: "desc" }, select: { id: true, number: true, paidAmount: true, party: { select: { name: true } }, account: { select: { name: true } } } });
    const atSale: Line[] = [
      ...salePays.map((p) => {
        const de = dayEndKind(p.voucher.note);
        return { key: `p${p.id}`, open: { kind: "sale" as const, id: p.voucher.id }, title: de ? (de === "WHOLESALE" ? "Wholesale day total" : "Retail day total") : (p.voucher.party?.name ?? "Walk-in customer"), sub: `${p.voucher.number} · ${p.account.name} (${cashOrBank(p.account.type)})`, amount: D(p.amount) };
      }),
      ...dayRecs.map((r) => ({ key: `dr${r.id}`, open: null, title: "Day closing", sub: `${r.account.name} (${cashOrBank(r.account.type)}) · from the portal`, amount: D(r.amount) })),
      ...totals.map((t) => ({ key: `t${t.id}`, open: null, title: `${chText(t.channel)} day total`, sub: `Imported · ${t.account!.name}`, amount: D(t.sales) })),
    ];
    sections = [
      { title: "Received at sale", lines: atSale },
      { title: "Receipts from parties", lines: receipts.map((v) => ({ key: `v${v.id}`, open: null, title: v.party?.name ?? "No party", sub: [v.number, v.account?.name, v.note].filter(Boolean).join(" · "), amount: D(v.amount) })) },
      ...(supRefunds.length ? [{ title: "Refunds from suppliers", lines: supRefunds.map((v) => ({ key: `r${v.id}`, open: { kind: "purchase" as const, id: v.id }, title: v.party?.name ?? "No party", sub: [v.number, "Purchase return", v.account?.name].filter(Boolean).join(" · "), amount: D(v.paidAmount).neg(), tag: "Return" })) }] : []),
    ];
  }

  if (kind === "out") {
    const [payments, purchases, expenses] = await Promise.all([
      db.voucher.findMany({ where: { type: "PAYMENT", status: "ACTIVE", date: day }, orderBy: { id: "desc" }, select: { id: true, number: true, amount: true, note: true, party: { select: { name: true } }, account: { select: { name: true } } } }),
      db.voucher.findMany({ where: { type: "PURCHASE", status: "ACTIVE", date: day, paidAmount: { gt: 0 } }, orderBy: { id: "desc" }, select: { id: true, number: true, amount: true, paidAmount: true, party: { select: { name: true } } } }),
      db.voucher.findMany({ where: { type: "EXPENSE", status: "ACTIVE", date: day }, orderBy: { id: "desc" }, select: { id: true, number: true, amount: true, note: true, expenseCategory: { select: { name: true } }, account: { select: { name: true } } } }),
    ]);
    // money given back on sales returns (negative payments at the sale)
    const custRefunds = await db.voucherPayment.findMany({ where: { amount: { lt: 0 }, voucher: { type: "SALE", status: "ACTIVE", date: day } }, orderBy: { id: "desc" }, select: { id: true, amount: true, account: { select: { name: true, type: true } }, voucher: { select: { id: true, number: true, party: { select: { name: true } } } } } });
    sections = [
      { title: "Payments to parties", lines: payments.map((v) => ({ key: `v${v.id}`, open: null, title: v.party?.name ?? "No party", sub: [v.number, v.account?.name, v.note].filter(Boolean).join(" · "), amount: D(v.amount) })) },
      { title: "Paid at purchase", lines: purchases.map((v) => ({ key: `v${v.id}`, open: { kind: "purchase" as const, id: v.id }, title: v.party?.name ?? "No party", sub: v.number, amount: D(v.paidAmount), extra: { label: "Purchase", amount: D(v.amount) } })) },
      { title: "Expenses", lines: expenses.map((v) => ({ key: `v${v.id}`, open: null, title: v.expenseCategory?.name ?? "Expense", sub: [v.number, v.account?.name, v.note].filter(Boolean).join(" · "), amount: D(v.amount) })) },
      ...(custRefunds.length ? [{ title: "Refunds to customers", lines: custRefunds.map((p) => ({ key: `p${p.id}`, open: { kind: "sale" as const, id: p.voucher.id }, title: p.voucher.party?.name ?? "Walk-in customer", sub: `${p.voucher.number} · Sales return · ${p.account.name} (${cashOrBank(p.account.type)})`, amount: D(p.amount).neg(), tag: "Return" })) }] : []),
    ];
  }

  const out = sections.map((s) => ({ title: s.title, total: num(s.lines.reduce((a, l) => a.plus(l.amount), ZERO)), lines: s.lines.map((l) => ({ ...l, amount: num(l.amount), extra: l.extra ? { label: l.extra.label, amount: num(l.extra.amount) } : null })) }));
  return {
    kind,
    date,
    total: num(sections.reduce((a, s) => s.lines.reduce((b, l) => b.plus(l.amount), a), ZERO)),
    profit: profit === null ? null : num(profit),
    pending: num(pending),
    sections: out,
  };
});
