// Every PDF the portal exports is built here on the shared BrandedPdf template, from the same
// queries and filters as the matching screen.
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { D, ZERO, fmtMoney, fmtQty, type Decimal } from "../num";
import { fromDate, toDate, todayStr, monthStart, monthEnd, isDateStr, fmtDateLong } from "../dates";
import { invoiceDues, settledFrom, settledOn, withAgainst } from "../settlements";
import { parsePayShow, payRecordFrom } from "../pay-record";
import { PAY_WAYS, parsePayWay } from "../wholesale-pay";
import { buildReport, REPORTS, PARTY_REPORTS, PROFIT_VIEWS, parseProfitView, type Col, type Report } from "../reports";
import { COST_FILTERS, parseCostFilter } from "../sale-profit";
import { partyBalances, partyTotalsOf, accountBalances, stockPosition, partyStatement, accountBook, balanceDrCr, netWords, LEDGER_KINDS, type LedgerKind } from "../ledger";
import { filterParties, parseShow, SHOW, ROLE_LABEL } from "../parties";
import { groupStockValues, totalStockValue } from "../group-stock";
import { ensureStock } from "../stock";
import { getShopProfile, pdfFileName, type ShopProfile } from "./profile";
import { BrandedPdf, pdfDate, type PdfCol, type SummaryRow } from "./template";
import { rupeesInWords } from "./words";
import { rgb } from "pdf-lib";
import { isMonthStr, monthLabel, monthShort, monthlySales, parseMonths } from "../monthly-sales";
import { RETAIL_DAY_END_NOTE, WHOLESALE_DAY_END_NOTE, wholesaleNotes } from "../day-end";

export type PdfResult = { bytes: Uint8Array; filename: string };
type SP = Record<string, string | undefined>;

const m = (v: Decimal.Value | { toString(): string }) => fmtMoney(v);
const q = (v: Decimal.Value | { toString(): string }) => fmtQty(v);
const ACC_TYPE: Record<string, string> = { CASH: "Cash", BANK: "Bank", UPI: "UPI" };
/** "Cash", "SBI current (Bank)", "UPI (SBI)": the account with its kind, without saying it twice. */
const accLabel = (a: { name: string; type: string }) => (a.name.toLowerCase().includes(ACC_TYPE[a.type].toLowerCase()) ? a.name : `${a.name} (${ACC_TYPE[a.type]})`);

function range(sp: SP, defFrom?: string) {
  const today = todayStr();
  const from = isDateStr(sp.from) ? sp.from : defFrom ?? monthStart(today);
  const to = isDateStr(sp.to) ? sp.to : today;
  return { from, to };
}
const periodText = (from: string, to: string) => (from === to ? pdfDate(from) : `${pdfDate(from)} to ${pdfDate(to)}`);

/** File name part for a period: one day, a whole month, or from_to. */
export function rangeSuffix(from: string, to: string) {
  if (from === to) return from;
  if (from === monthStart(from) && from.slice(0, 7) === to.slice(0, 7) && (to === monthEnd(from) || to === todayStr())) return from.slice(0, 7);
  if (from.endsWith("-01-01") && from.slice(0, 4) === to.slice(0, 4) && (to.endsWith("-12-31") || to === todayStr())) return from.slice(0, 4);
  return `${from}_to_${to}`;
}

async function start(profile: ShopProfile | null, o: Parameters<typeof BrandedPdf.create>[1]) {
  return BrandedPdf.create(profile ?? (await getShopProfile()), o);
}

// ---------------------------------------------------------------------------------------------
// Single entries: invoices and vouchers
// ---------------------------------------------------------------------------------------------

export async function voucherPdf(id: number): Promise<PdfResult> {
  const v = await db.voucher.findUnique({
    where: { id },
    include: {
      party: true,
      account: true,
      toAccount: true,
      expenseCategory: true,
      payments: { include: { account: true }, orderBy: { id: "asc" } },
      valueLines: { orderBy: { id: "asc" }, include: { group: { select: { name: true } }, ledger: { select: { name: true } } } },
      lines: { orderBy: { id: "asc" }, include: { product: { select: { name: true, unit: true, code: true, group: { select: { name: true } } } } } },
    },
  });
  if (!v) throw new NotFound("That entry was not found.");
  const profile = await getShopProfile();
  const date = fromDate(v.date);
  const cancelled = v.status === "CANCELLED";
  const amount = D(v.amount), paid = D(v.paidAmount);
  const partyLines = (p: typeof v.party, fallback: string) => (p ? [p.name, p.town ?? "", p.phone ? `Phone: ${p.phone}` : ""] : [fallback]);

  if (v.type === "SALE") {
    const wholesale = v.channel === "WHOLESALE";
    const pdf = await start(profile, { title: v.isReturn ? "Sales Return (Credit Note)" : "Sales Invoice", number: v.number, date, cancelled, subtitle: (wholesale ? "Wholesale sale" : "Retail sale") + (v.isReturn ? " · goods returned; amounts are shown as minus" : "") });
    const received = v.payments.length ? v.payments.map((p) => `${accLabel(p.account)}: ${m(p.amount)}`) : [paid.gt(0) ? m(paid) : "Nothing received at the time of sale"];
    pdf.boxes([
      { title: "Bill to", lines: partyLines(v.party, "Walk-in customer") },
      { title: "Invoice details", lines: [`Invoice no. ${v.number}`, `Date: ${pdfDate(date)} (${fmtDateLong(date)})`, `Type: ${wholesale ? "Wholesale" : "Retail"}`, cancelled ? `Status: Cancelled${v.cancelReason ? " (" + v.cancelReason + ")" : ""}` : "Status: Active"] },
    ]);
    let subtotal = ZERO;
    const rows: string[][] = [];
    let n = 1;
    for (const l of v.valueLines) {
      const desc = [l.item, l.narration].filter((s) => s && s.trim()).join(" · ") || l.group.name;
      rows.push([String(n++), desc, l.qty !== null ? `${q(l.qty)} ${l.unit ?? ""}`.trim() : "", l.rate !== null ? m(l.rate) : "", m(l.sales)]);
      subtotal = subtotal.plus(D(l.sales));
    }
    for (const l of v.lines) {
      const gross = l.rate !== null ? D(l.rate).times(D(l.qty)).toDecimalPlaces(2) : D(l.amount);
      const price = l.rate !== null ? D(l.rate) : D(l.qty).isZero() ? ZERO : D(l.amount).div(D(l.qty));
      rows.push([String(n++), l.product.name + (l.product.code ? ` (${l.product.code})` : ""), `${q(l.qty)} ${l.product.unit}`, m(price), m(gross)]);
      subtotal = subtotal.plus(gross);
    }
    pdf.table(
      [{ label: "#", w: 22, align: "center" }, { label: "Item / description", w: 270 }, { label: "Qty", w: 60, align: "right" }, { label: "Unit price", w: 72, align: "right" }, { label: "Total", w: 80, align: "right" }],
      rows,
      { empty: "No lines on this invoice." },
    );
    const discount = D(v.discount);
    // money received later against this invoice, and goods returned from it on account
    const inv = v.isReturn || cancelled ? undefined : (await invoiceDues(db, { ids: [v.id] }))[0];
    const later = inv ? (await settledOn(db, [v.id])).get(v.id) ?? [] : [];
    const balance = inv ? inv.due : amount.minus(paid);
    const sum: SummaryRow[] = [{ label: "Subtotal", value: m(subtotal) }];
    if (!discount.isZero()) sum.push({ label: "Discount", value: "−" + m(discount) });
    const freight = D(v.freight);
    if (!freight.isZero()) sum.push({ label: "Freight / transport", value: m(freight) });
    const roundOff = amount.minus(subtotal.minus(discount).plus(freight));
    if (!roundOff.isZero()) sum.push({ label: "Adjustment", value: m(roundOff) });
    sum.push({ label: "Grand total", value: m(amount), strong: true }, { label: later.length ? "Paid at sale" : "Paid", value: m(paid), tone: "good" });
    if (inv?.settled.gt(0)) sum.push({ label: "Received later", value: m(inv.settled), tone: "good" });
    if (inv?.closed.gt(0)) sum.push({ label: "Received earlier", value: m(inv.closed), tone: "good" });
    if (inv?.returned.gt(0)) sum.push({ label: "Goods returned", value: "−" + m(inv.returned) });
    sum.push({ label: "Balance due", value: m(balance.gt(0) ? balance : ZERO), strong: true, tone: balance.gt(0) ? "bad" : undefined });
    pdf.summary(sum);
    pdf.paragraph("Amount in words", rupeesInWords(amount));
    pdf.paragraph("Payment received", [...received, ...later.map((x) => `${pdfDate(x.date)} · ${x.number} · ${x.account}: ${m(x.amount)}`), ...(inv?.closed.gt(0) ? [`Received earlier: ${m(inv.closed)}`] : [])].join("\n"));
    // bank details and payment QR from Settings (customer-facing sales invoices, not credit notes)
    if (!v.isReturn) await pdf.paymentDetails();
    if (v.note) pdf.paragraph("Notes", v.note);
    await pdf.signatures(["Customer's signature", `For ${profile.shopName}`], { signed: true });
    return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, v.isReturn ? "SalesReturn" : "SalesInvoice", v.number) };
  }

  if (v.type === "PURCHASE") {
    const pdf = await start(profile, { title: v.isReturn ? "Purchase Return (Debit Note)" : "Purchase Invoice", number: v.number, date, cancelled, ...(v.isReturn ? { subtitle: "Goods returned to the supplier; amounts are shown as minus" } : {}) });
    pdf.boxes([
      { title: "Supplier", lines: partyLines(v.party, "No supplier recorded") },
      { title: "Purchase details", lines: [`Entry no. ${v.number}`, `Date: ${pdfDate(date)}`, v.billNo ? `Supplier bill no.: ${v.billNo}` : "", cancelled ? `Status: Cancelled${v.cancelReason ? " (" + v.cancelReason + ")" : ""}` : "Status: Active"] },
    ]);
    let subtotal = ZERO;
    const rows = v.lines.map((l, i) => {
      subtotal = subtotal.plus(D(l.amount));
      return [String(i + 1), l.product.name + (l.product.code ? ` (${l.product.code})` : ""), l.product.group?.name ?? "", `${q(l.qty)} ${l.product.unit}`, D(l.qty).isZero() ? "–" : m(D(l.amount).div(D(l.qty))), m(l.amount)];
    });
    pdf.table(
      [{ label: "#", w: 22, align: "center" }, { label: "Item", w: 190 }, { label: "Group", w: 80 }, { label: "Qty", w: 60, align: "right" }, { label: "Unit price", w: 72, align: "right" }, { label: "Total", w: 80, align: "right" }],
      rows,
      { empty: "No items on this purchase." },
    );
    const balance = amount.minus(paid);
    const sum: SummaryRow[] = [{ label: "Subtotal", value: m(subtotal) }];
    const freight = D(v.freight);
    if (!freight.isZero()) sum.push({ label: "Freight / transport", value: m(freight) });
    const diff = amount.minus(subtotal).minus(freight);
    if (!diff.isZero()) sum.push({ label: "Adjustment", value: m(diff) });
    sum.push({ label: "Grand total", value: m(amount), strong: true }, { label: `Paid${v.account ? " (" + v.account.name + ")" : ""}`, value: m(paid), tone: "good" }, { label: "Balance due", value: m(balance.gt(0) ? balance : ZERO), strong: true, tone: balance.gt(0) ? "bad" : undefined });
    pdf.summary(sum);
    pdf.paragraph("Amount in words", rupeesInWords(amount));
    if (v.note) pdf.paragraph("Notes", v.note);
    return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, v.isReturn ? "PurchaseReturn" : "PurchaseInvoice", v.number) };
  }

  if (v.type === "RECEIPT" || v.type === "PAYMENT" || v.type === "EXPENSE" || v.type === "TRANSFER") {
    const T = { RECEIPT: ["Receipt Voucher", "ReceiptVoucher", "Received from"], PAYMENT: ["Payment Voucher", "PaymentVoucher", "Paid to"], EXPENSE: ["Expense Voucher", "ExpenseVoucher", "Expense"], TRANSFER: ["Transfer Voucher", "TransferVoucher", "Transfer"] }[v.type];
    const pdf = await start(profile, { title: T[0], number: v.number, date, cancelled });
    const method = v.account ? accLabel(v.account) : "–";
    const party =
      v.type === "EXPENSE" ? [v.expenseCategory?.name ?? "Expense", "Expense category"] : v.type === "TRANSFER" ? [`${v.account?.name ?? "-"} → ${v.toAccount?.name ?? "-"}`, "Between own accounts (not income or expense)"] : partyLines(v.party, "-");
    pdf.boxes([
      { title: T[2], lines: party },
      { title: "Voucher details", lines: [`Voucher no. ${v.number}`, `Date: ${pdfDate(date)} (${fmtDateLong(date)})`, cancelled ? `Status: Cancelled${v.cancelReason ? " (" + v.cancelReason + ")" : ""}` : "Status: Active"] },
    ]);
    const methodLabel = v.type === "RECEIPT" ? "Received into" : v.type === "TRANSFER" ? "From → to" : "Paid from";
    pdf.table(
      [{ label: "Particulars", w: 240 }, { label: "Payment method", w: 140 }, { label: "Reference", w: 90 }, { label: "Amount", w: 90, align: "right" }],
      [[v.type === "RECEIPT" ? `Received from ${v.party?.name ?? "-"}${/advance/i.test(v.note ?? "") ? " (advance)" : ""}` : v.type === "PAYMENT" ? `Paid to ${v.party?.name ?? "-"}${/advance/i.test(v.note ?? "") ? " (advance)" : ""}` : v.type === "EXPENSE" ? `Expense: ${v.expenseCategory?.name ?? "-"}` : "Transfer between accounts", v.type === "TRANSFER" ? `${v.account?.name ?? "-"} → ${v.toAccount?.name ?? "-"}` : `${methodLabel}: ${method}`, v.number, m(amount)]],
      { total: ["Total", "", "", m(amount)] },
    );
    if (v.type === "RECEIPT") {
      const against = (await settledFrom(db, [v.id])).get(v.id) ?? [];
      if (against.length) {
        const dues = new Map((await invoiceDues(db, { ids: against.map((a) => a.saleId) })).map((x) => [x.id, x]));
        const rest = amount.minus(against.reduce((a, x) => a.plus(x.amount), ZERO));
        pdf.table(
          [{ label: "Against invoice", w: 150 }, { label: "Invoice date", w: 110 }, { label: "Invoice total", w: 100, align: "right" }, { label: "This receipt", w: 100, align: "right" }, { label: "Still due", w: 100, align: "right" }],
          [...against.map((a) => [a.number, pdfDate(a.date), dues.has(a.saleId) ? m(dues.get(a.saleId)!.amount) : "", m(a.amount), dues.has(a.saleId) ? m(dues.get(a.saleId)!.due) : ""]), ...(rest.gt(0) ? [["On account (no invoice)", "", "", m(rest), ""]] : [])],
          { total: ["Total", "", "", m(amount), ""] },
        );
      }
    }
    pdf.paragraph("Amount in words", rupeesInWords(amount));
    if (v.note) pdf.paragraph("Narration / reference", v.note);
    if (v.partyId && (v.type === "RECEIPT" || v.type === "PAYMENT")) {
      const b = (await partyBalances(undefined, { ids: [v.partyId] }))[0];
      if (b) pdf.paragraph("Account balance now", `Receivable (In) ${m(b.receive)} · Payable (Out) ${m(b.pay)} · ${netWords(b.balance, m)}`);
    }
    await pdf.signatures(v.type === "RECEIPT" ? ["Paid by", `Received by, for ${profile.shopName}`] : v.type === "PAYMENT" ? ["Receiver's signature", `For ${profile.shopName}`] : ["Prepared by", "Authorised signatory"], { signed: v.type === "RECEIPT" });
    return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, T[1], v.number) };
  }

  // stock adjustment / opening stock
  const opening = v.type === "OPENING_STOCK";
  const pdf = await start(profile, { title: opening ? "Opening Stock" : "Stock Adjustment", number: v.number, date, cancelled });
  pdf.table(
    opening
      ? [{ label: "#", w: 22, align: "center" }, { label: "Item", w: 220 }, { label: "Group", w: 100 }, { label: "Qty", w: 70, align: "right" }, { label: "Value", w: 90, align: "right" }]
      : [{ label: "#", w: 22, align: "center" }, { label: "Item", w: 200 }, { label: "Group", w: 90 }, { label: "Qty +/−", w: 70, align: "right" }, { label: "Reason", w: 130 }],
    v.lines.map((l, i) => [String(i + 1), l.product.name, l.product.group?.name ?? "", `${q(l.qty)} ${l.product.unit}`, opening ? m(l.amount) : l.reason ?? ""]),
    opening ? { total: ["", "Total", "", "", m(v.lines.reduce((a, l) => a.plus(D(l.amount)), ZERO))] } : {},
  );
  if (v.note) pdf.paragraph("Notes", v.note);
  return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, opening ? "OpeningStock" : "StockAdjustment", v.number) };
}

export class NotFound extends Error {}

// ---------------------------------------------------------------------------------------------
// Lists with the screen's filters
// ---------------------------------------------------------------------------------------------

const LIST_CAP = 5000;

async function partyName(id?: number) {
  return id ? (await db.party.findUnique({ where: { id }, select: { name: true } }))?.name ?? "" : "";
}
async function groupName(id?: number | "none") {
  if (id === "none") return "No group";
  return id ? (await db.productGroup.findUnique({ where: { id }, select: { name: true } }))?.name ?? "" : "";
}

/** Sales list (Sales page filters: dates, type, customer, group, item/narration, invoice no.). */
export async function salesListPdf(sp: SP): Promise<PdfResult> {
  const { from, to } = range(sp);
  const channel = sp.channel === "RETAIL" || sp.channel === "WHOLESALE" ? sp.channel : undefined;
  const partyId = Number(sp.party) || undefined;
  const groupId = Number(sp.group) || undefined;
  const item = sp.item?.trim();
  const qs = sp.q?.trim();
  const where: Prisma.VoucherWhereInput = {
    type: "SALE",
    date: { gte: toDate(from), lte: toDate(to) },
    ...(channel ? { channel } : {}),
    ...(partyId ? { partyId } : {}),
    ...(qs ? { number: { contains: qs, mode: "insensitive" } } : {}),
    ...(item
      ? { OR: [{ lines: { some: { ...(groupId ? { groupId } : {}), product: { name: { contains: item, mode: "insensitive" } } } } }, { valueLines: { some: { ...(groupId ? { groupId } : {}), narration: { contains: item, mode: "insensitive" } } } }] }
      : groupId
        ? { OR: [{ lines: { some: { groupId } } }, { valueLines: { some: { groupId } } }] }
        : {}),
  };
  const showDays = !partyId && !groupId && !item && !qs;
  const [profile, rows, dayTotals, pName, gName] = await Promise.all([
    getShopProfile(),
    db.voucher.findMany({
      where,
      select: { id: true, number: true, date: true, channel: true, amount: true, paidAmount: true, status: true, party: { select: { name: true } }, lines: { select: { qty: true, product: { select: { name: true } } } }, valueLines: { select: { narration: true, item: true, group: { select: { name: true } } } } },
      orderBy: [{ date: "asc" }, { id: "asc" }],
      take: LIST_CAP,
    }),
    showDays ? db.dailySalesTotal.findMany({ where: { date: { gte: toDate(from), lte: toDate(to) }, ...(channel ? { channel } : {}) }, include: { account: { select: { name: true } } }, orderBy: [{ date: "asc" }, { channel: "asc" }] }) : [],
    partyName(partyId),
    groupName(groupId),
  ]);
  const title = channel === "RETAIL" ? "Retail Sales Report" : channel === "WHOLESALE" ? "Wholesale Sales Report" : "Sales Report";
  const pdf = await start(profile, { title, subtitle: `Period: ${periodText(from, to)}`, landscape: false });
  pdf.details([["Period", periodText(from, to)], ["Type", channel === "RETAIL" ? "Retail" : channel === "WHOLESALE" ? "Wholesale" : "All"], ["Customer", pName || "All"], ["Group", gName || "All"], ["Item / narration", item ?? ""], ["Invoice no.", qs ?? ""]]);
  const act = rows.filter((r) => r.status === "ACTIVE");
  const tot = act.reduce((a, r) => a.plus(D(r.amount)), ZERO), rec = act.reduce((a, r) => a.plus(D(r.paidAmount)), ZERO);
  pdf.table(
    [{ label: "Date", w: 58 }, { label: "No.", w: 50 }, { label: "Type", w: 60 }, { label: "Customer", w: 95 }, { label: "Items / narration", w: 144 }, { label: "Total", w: 68, align: "right" }, { label: "Received", w: 64, align: "right" }, { label: "Due", w: 60, align: "right" }],
    rows.map((r) => {
      const due = D(r.amount).minus(D(r.paidAmount));
      const items = [...r.valueLines.map((l) => [l.group.name, l.item, l.narration].filter((s) => s && s.trim()).join(": ")), ...r.lines.map((l) => `${l.product.name} × ${q(l.qty)}`)].join(", ");
      return [pdfDate(r.date), r.number, r.channel === "WHOLESALE" ? "Wholesale" : "Retail", r.party?.name ?? "Walk-in", r.status === "CANCELLED" ? `CANCELLED · ${items}` : items, m(r.amount), m(r.paidAmount), due.gt(0) ? m(due) : "–"];
    }),
    { total: ["", "", "", "", `Total (${act.length} active sale${act.length === 1 ? "" : "s"})`, m(tot), m(rec), m(tot.minus(rec))], empty: "No sales for these filters." },
  );
  if (dayTotals.length) {
    pdf.heading("Day totals from WhatsApp (not split by item)");
    pdf.table(
      [{ label: "Date", w: 70 }, { label: "Type", w: 80 }, { label: "Sales", w: 90, align: "right" }, { label: "Profit", w: 90, align: "right" }, { label: "Money went to", w: 150 }],
      dayTotals.map((t) => [pdfDate(t.date), t.channel === "WHOLESALE" ? "Wholesale" : "Retail", m(t.sales), m(t.profit), t.account?.name ?? "Not posted to cash/bank"]),
      { total: ["Total", "", m(dayTotals.reduce((a, t) => a.plus(D(t.sales)), ZERO)), m(dayTotals.reduce((a, t) => a.plus(D(t.profit)), ZERO)), ""] },
    );
  }
  const retail = act.filter((r) => r.channel !== "WHOLESALE").reduce((a, r) => a.plus(D(r.amount)), ZERO);
  pdf.summary([{ label: "Retail sales", value: m(retail) }, { label: "Wholesale sales", value: m(tot.minus(retail)) }, { label: "Total sales", value: m(tot), strong: true }, { label: "Received at sale", value: m(rec), tone: "good" }, { label: "On credit", value: m(tot.minus(rec)), strong: true }], { title: "Summary" });
  return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, "Sales", rangeSuffix(from, to)) };
}

/** Purchases list (dates, supplier, search). */
export async function purchasesListPdf(sp: SP): Promise<PdfResult> {
  const { from, to } = range(sp);
  const partyId = Number(sp.party) || undefined;
  const qs = sp.q?.trim();
  const [profile, rows, pName] = await Promise.all([
    getShopProfile(),
    db.voucher.findMany({
      where: {
        type: "PURCHASE",
        date: { gte: toDate(from), lte: toDate(to) },
        ...(partyId ? { partyId } : {}),
        ...(qs ? { OR: [{ number: { contains: qs, mode: "insensitive" } }, { billNo: { contains: qs, mode: "insensitive" } }, { note: { contains: qs, mode: "insensitive" } }, { lines: { some: { product: { name: { contains: qs, mode: "insensitive" } } } } }] } : {}),
      },
      include: { party: { select: { name: true } }, lines: { select: { qty: true, product: { select: { name: true, unit: true } } } } },
      orderBy: [{ date: "asc" }, { id: "asc" }],
      take: LIST_CAP,
    }),
    partyName(partyId),
  ]);
  const pdf = await start(profile, { title: "Purchase Report", subtitle: `Period: ${periodText(from, to)}` });
  pdf.details([["Period", periodText(from, to)], ["Supplier", pName || "All"], ["Search", qs ?? ""]]);
  const act = rows.filter((r) => r.status === "ACTIVE");
  const tot = act.reduce((a, r) => a.plus(D(r.amount)), ZERO), paid = act.reduce((a, r) => a.plus(D(r.paidAmount)), ZERO);
  pdf.table(
    [{ label: "Date", w: 58 }, { label: "No.", w: 52 }, { label: "Bill no.", w: 55 }, { label: "Supplier", w: 95 }, { label: "Items", w: 150 }, { label: "Total", w: 68, align: "right" }, { label: "Paid", w: 64, align: "right" }, { label: "Due", w: 60, align: "right" }],
    rows.map((r) => {
      const due = D(r.amount).minus(D(r.paidAmount));
      const items = r.lines.map((l) => `${l.product.name} × ${q(l.qty)} ${l.product.unit}`).join(", ");
      return [pdfDate(r.date), r.number, r.billNo ?? "", r.party?.name ?? "–", r.status === "CANCELLED" ? `CANCELLED · ${items}` : items, m(r.amount), m(r.paidAmount), due.gt(0) ? m(due) : "–"];
    }),
    { total: ["", "", "", "", `Total (${act.length} active)`, m(tot), m(paid), m(tot.minus(paid))], empty: "No purchases for these filters." },
  );
  pdf.summary([{ label: "Total purchases", value: m(tot), strong: true }, { label: "Paid", value: m(paid), tone: "good" }, { label: "Unpaid (on account)", value: m(tot.minus(paid)), strong: true }], { title: "Summary" });
  return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, "Purchases", rangeSuffix(from, to)) };
}

/** Payments & receipts list (dir = in | out | both). */
export async function moneyListPdf(sp: SP): Promise<PdfResult> {
  const { from, to } = range(sp);
  const partyId = Number(sp.party) || undefined;
  const dir = sp.dir === "in" ? "in" : sp.dir === "out" ? "out" : "";
  const types = dir === "in" ? ["RECEIPT"] : dir === "out" ? ["PAYMENT"] : ["RECEIPT", "PAYMENT"];
  const qs = sp.q?.trim();
  const [profile, rows, pName] = await Promise.all([
    getShopProfile(),
    db.voucher.findMany({
      where: {
        type: { in: types as ("RECEIPT" | "PAYMENT")[] },
        date: { gte: toDate(from), lte: toDate(to) },
        ...(partyId ? { partyId } : {}),
        ...(qs ? { OR: [{ number: { contains: qs, mode: "insensitive" } }, { note: { contains: qs, mode: "insensitive" } }, { party: { name: { contains: qs, mode: "insensitive" } } }] } : {}),
      },
      include: { party: true, account: true },
      orderBy: [{ date: "asc" }, { id: "asc" }],
      take: LIST_CAP,
    }),
    partyName(partyId),
  ]);
  const title = dir === "in" ? "Receipt Report" : dir === "out" ? "Payment Report" : "Payments & Receipts Report";
  const pdf = await start(profile, { title, subtitle: `Period: ${periodText(from, to)}` });
  pdf.details([["Period", periodText(from, to)], ["Direction", dir === "in" ? "Received" : dir === "out" ? "Paid" : "Both"], [dir === "in" ? "Customer" : dir === "out" ? "Supplier" : "Party", pName || "All"], ["Search", qs ?? ""]]);
  const act = rows.filter((r) => r.status === "ACTIVE");
  const tin = act.filter((r) => r.type === "RECEIPT").reduce((a, r) => a.plus(D(r.amount)), ZERO);
  const tout = act.filter((r) => r.type === "PAYMENT").reduce((a, r) => a.plus(D(r.amount)), ZERO);
  const both = !dir;
  const against = await settledFrom(db, rows.map((r) => r.id));
  const cols: PdfCol[] = [{ label: "Date", w: 58 }, { label: "Voucher no.", w: 60 }, { label: "Party", w: 110 }, { label: "Payment method", w: 95 }, { label: "Reference / note", w: 140 }, ...(both ? [{ label: "Received", w: 70, align: "right" as const }, { label: "Paid", w: 70, align: "right" as const }] : [{ label: "Amount", w: 80, align: "right" as const }])];
  pdf.table(
    cols,
    rows.map((r) => {
      const base = [pdfDate(r.date), r.number, r.party?.name ?? "", r.account ? accLabel(r.account) : "", (r.status === "CANCELLED" ? "CANCELLED · " : "") + withAgainst(against.get(r.id), r.note)];
      return both ? [...base, r.type === "RECEIPT" ? m(r.amount) : "", r.type === "PAYMENT" ? m(r.amount) : ""] : [...base, m(r.amount)];
    }),
    { total: both ? ["", "", "", "", "Total (active)", m(tin), m(tout)] : ["", "", "", "", "Total (active)", m(dir === "in" ? tin : tout)], empty: "No records for these filters." },
  );
  // split by method (cash / bank / UPI)
  const byAcc = new Map<string, Decimal>();
  for (const r of act) byAcc.set(r.account?.name ?? "-", (byAcc.get(r.account?.name ?? "-") ?? ZERO).plus(r.type === "RECEIPT" ? D(r.amount) : D(r.amount).neg()));
  const sum: SummaryRow[] = [...byAcc.entries()].map(([k, v]) => ({ label: k, value: m(both ? v : v.abs()) }));
  if (both) sum.push({ label: "Received", value: m(tin), tone: "good" }, { label: "Paid", value: m(tout), tone: "bad" }, { label: "Net", value: m(tin.minus(tout)), strong: true });
  else sum.push({ label: dir === "in" ? "Total received" : "Total paid", value: m(dir === "in" ? tin : tout), strong: true });
  pdf.summary(sum, { title: "By payment method" });
  return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, dir === "in" ? "Receipts" : dir === "out" ? "Payments" : "PaymentsReceipts", rangeSuffix(from, to)) };
}

export async function expensesListPdf(sp: SP): Promise<PdfResult> {
  const { from, to } = range(sp);
  const qs = sp.q?.trim();
  const [profile, rows] = await Promise.all([
    getShopProfile(),
    db.voucher.findMany({
      where: { type: "EXPENSE", date: { gte: toDate(from), lte: toDate(to) }, ...(qs ? { OR: [{ note: { contains: qs, mode: "insensitive" } }, { expenseCategory: { name: { contains: qs, mode: "insensitive" } } }] } : {}) },
      include: { expenseCategory: true, account: true },
      orderBy: [{ date: "asc" }, { id: "asc" }],
      take: LIST_CAP,
    }),
  ]);
  const pdf = await start(profile, { title: "Expense Report", subtitle: `Period: ${periodText(from, to)}` });
  pdf.details([["Period", periodText(from, to)], ["Search", qs ?? ""]]);
  const act = rows.filter((r) => r.status === "ACTIVE");
  const total = act.reduce((a, r) => a.plus(D(r.amount)), ZERO);
  pdf.table(
    [{ label: "Date", w: 58 }, { label: "No.", w: 55 }, { label: "Category", w: 100 }, { label: "Note", w: 170 }, { label: "Paid from", w: 95 }, { label: "Amount", w: 75, align: "right" }],
    rows.map((r) => [pdfDate(r.date), r.number, r.expenseCategory?.name ?? "", (r.status === "CANCELLED" ? "CANCELLED · " : "") + (r.note ?? ""), r.account?.name ?? "", m(r.amount)]),
    { total: ["", "", "", "", "Total", m(total)], empty: "No expenses for these filters." },
  );
  const byCat = new Map<string, Decimal>();
  for (const r of act) byCat.set(r.expenseCategory?.name ?? "-", (byCat.get(r.expenseCategory?.name ?? "-") ?? ZERO).plus(D(r.amount)));
  pdf.summary([...[...byCat.entries()].sort((a, b) => b[1].cmp(a[1])).map(([k, v]) => ({ label: k, value: m(v) })), { label: "Total expenses", value: m(total), strong: true }], { title: "By category" });
  return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, "Expenses", rangeSuffix(from, to)) };
}

/** Stock report as on a date: group summary, then items (Stock page filters). */
export async function stockPdf(sp: SP): Promise<PdfResult> {
  const date = isDateStr(sp.date) ? sp.date : todayStr();
  const groupParam = sp.group === "none" || sp.group === "-1" ? "none" : Number(sp.group) || undefined;
  const search = sp.q?.toLowerCase().trim();
  const [profile, all, groups, gStock, gName] = await Promise.all([getShopProfile(), stockPosition(date, undefined, { groupId: groupParam }), db.productGroup.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, active: true } }), groupStockValues(date), groupName(groupParam)]);
  const rows = all.filter((r) => (r.product.active || !r.qty.isZero()) && (!search || r.product.name.toLowerCase().includes(search) || r.product.code?.toLowerCase().startsWith(search)) && (sp.show !== "low" || r.low || r.negative));
  const value = rows.reduce((a, r) => a.plus(r.value), ZERO);
  const pdf = await start(profile, { title: "Stock Report", subtitle: `Stock as at end of ${fmtDateLong(date)}, valued at weighted average cost` });
  pdf.details([["As at", pdfDate(date)], ["Group", gName || "All groups"], ["Show", sp.show === "low" ? "Low or below zero" : "All items"], ["Search", sp.q ?? ""]]);
  if (groupParam === undefined && !search && sp.show !== "low") {
    pdf.heading("By group");
    type G = { id: number | null; name: string; items: number; value: Decimal };
    const gm = new Map<number | null, G>();
    for (const r of rows) {
      const g = gm.get(r.product.groupId) ?? { id: r.product.groupId, name: r.product.group?.name ?? "No group", items: 0, value: ZERO };
      g.items++;
      g.value = g.value.plus(r.value);
      gm.set(r.product.groupId, g);
    }
    for (const g of groups) if ((g.active || gStock.has(g.id)) && !gm.has(g.id)) gm.set(g.id, { id: g.id, name: g.name, items: 0, value: ZERO });
    const gRows = [...gm.values()].sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : a.name.localeCompare(b.name)));
    pdf.table(
      [{ label: "Group", w: 140 }, { label: "Items", w: 50, align: "right" }, { label: "Items value", w: 90, align: "right" }, { label: "Value-based sales cost", w: 100, align: "right" }, { label: "Stock value", w: 90, align: "right" }, { label: "Basis", w: 90 }],
      gRows.map((g) => {
        const x = g.id === null ? undefined : gStock.get(g.id);
        return [g.name, String(g.items), m(g.value), x && !x.valueSalesCost.isZero() ? "−" + m(x.valueSalesCost) : "", m(x?.value ?? g.value), x?.count ? `Counted ${pdfDate(x.count.date)}` : "Estimated"];
      }),
      { total: ["Total", String(rows.length), m(value), "", m(totalStockValue(gStock)), ""] },
    );
    pdf.heading("Items");
  }
  pdf.table(
    [{ label: "Item", w: 170 }, { label: "Code", w: 55 }, { label: "Group", w: 95 }, { label: "Qty", w: 70, align: "right" }, { label: "Avg cost", w: 70, align: "right" }, { label: "Value", w: 80, align: "right" }, { label: "Status", w: 55 }],
    rows.map((r) => [r.product.name + (r.product.active ? "" : " (inactive)"), r.product.code ?? "", r.product.group?.name ?? "No group", `${q(r.qty)} ${r.product.unit}`, m(r.avgCost), m(r.value), r.negative ? "Short" : r.low ? "Low" : ""]),
    { total: ["Total", "", "", "", "", m(value), ""], empty: "No items for these filters." },
  );
  return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, "StockReport", date) };
}

/** One item's day-by-day stock movement. */
export async function productMovementPdf(id: number, sp: SP): Promise<PdfResult> {
  await ensureStock();
  const p = await db.product.findUnique({ where: { id }, include: { group: true } });
  if (!p) throw new NotFound("That item was not found.");
  const from = isDateStr(sp.from) ? sp.from : undefined;
  const to = isDateStr(sp.to) ? sp.to : undefined;
  const [profile, days] = await Promise.all([getShopProfile(), db.stockDay.findMany({ where: { productId: id, ...(from || to ? { date: { ...(from ? { gte: toDate(from) } : {}), ...(to ? { lte: toDate(to) } : {}) } } : {}) }, orderBy: { date: "asc" }, take: LIST_CAP })]);
  const period = from || to ? `${from ? pdfDate(from) : "start"} to ${to ? pdfDate(to) : "today"}` : "All dates";
  const pdf = await start(profile, { title: "Stock Movement Report", subtitle: `${p.name}${p.group ? " · " + p.group.name : ""} · unit ${p.unit}`, landscape: true });
  pdf.details([["Item", p.name], ["Code", p.code ?? ""], ["Group", p.group?.name ?? "No group"], ["Period", period]]);
  const n = (v: unknown) => D(v as string);
  const t = (k: "inQty" | "inValue" | "adjQty" | "soldQty" | "sales" | "costOfSales") => days.reduce((a, d) => a.plus(n(d[k])), ZERO);
  pdf.table(
    [{ label: "Date", w: 60 }, { label: "Opening qty", w: 60, align: "right" }, { label: "Purchased qty", w: 60, align: "right" }, { label: "Purchase value", w: 70, align: "right" }, { label: "Avg cost", w: 60, align: "right" }, { label: "Adjusted qty", w: 60, align: "right" }, { label: "Sold qty", w: 60, align: "right" }, { label: "Sales", w: 70, align: "right" }, { label: "Cost of sales", w: 70, align: "right" }, { label: "Profit", w: 65, align: "right" }, { label: "Closing qty", w: 60, align: "right" }, { label: "Closing value", w: 75, align: "right" }],
    days.map((d) => [pdfDate(d.date), q(n(d.openingQty)), n(d.inQty).isZero() ? "" : q(n(d.inQty)), n(d.inValue).isZero() ? "" : m(n(d.inValue)), m(n(d.avgCost)), n(d.adjQty).isZero() ? "" : q(n(d.adjQty)), n(d.soldQty).isZero() ? "" : q(n(d.soldQty)), n(d.sales).isZero() ? "" : m(n(d.sales)), n(d.costOfSales).isZero() ? "" : m(n(d.costOfSales)), n(d.sales).isZero() ? "" : m(n(d.sales).minus(n(d.costOfSales))), q(n(d.closingQty)), m(n(d.closingValue))]),
    { total: ["Total", "", q(t("inQty")), m(t("inValue")), "", q(t("adjQty")), q(t("soldQty")), m(t("sales")), m(t("costOfSales")), m(t("sales").minus(t("costOfSales"))), days.length ? q(n(days[days.length - 1].closingQty)) : "", days.length ? m(n(days[days.length - 1].closingValue)) : ""], empty: "No stock movement for this item in this period." },
  );
  return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, "StockMovement", `${p.name}_${from || to ? rangeSuffix(from ?? "start", to ?? todayStr()) : todayStr()}`) };
}

/** Customer / supplier balances (Customers & Suppliers page filters). Receivables and payables. */
export async function partiesPdf(sp: SP): Promise<PdfResult> {
  const [profile, all] = await Promise.all([getShopProfile(), partyBalances()]);
  // old links (type=CUSTOMER&due=1) still give the same list
  const show = parseShow(sp.show ?? (sp.due === "1" ? (sp.type === "SUPPLIER" ? "payable" : sp.type === "CUSTOMER" ? "receivable" : "") : sp.type));
  const status = sp.status === "active" || sp.status === "inactive" ? sp.status : "";
  const rows = filterParties(all, { q: sp.q, show, status });
  const title = show === "receivable" ? "Receivable Report" : show === "payable" ? "Payable Report" : "Party Balances";
  const pdf = await start(profile, { title, subtitle: `Balances as on ${fmtDateLong(todayStr())}`, date: todayStr() });
  pdf.details([["Show", SHOW[show]], ["Status", status === "active" ? "Active" : status === "inactive" ? "Inactive" : "Any"], ["Search", sp.q ?? ""]]);
  const t = partyTotalsOf(rows);
  const sorted = [...rows].sort((a, b) => (show === "payable" ? b.pay.cmp(a.pay) : b.receive.plus(b.pay).cmp(a.receive.plus(a.pay))));
  pdf.table(
    [{ label: "Party", w: 150 }, { label: "Role", w: 70 }, { label: "Phone", w: 78 }, { label: "Receivable (In)", w: 78, align: "right" }, { label: "Payable (Out)", w: 78, align: "right" }, { label: "Net", w: 86, align: "right" }],
    sorted.map((r) => [r.party.name + (r.party.active ? "" : " (inactive)"), ROLE_LABEL[r.party.type], r.party.phone ?? "", r.receive.gt(0) ? m(r.receive) : "", r.pay.gt(0) ? m(r.pay) : "", balanceDrCr(r.balance, m)]),
    { total: [`Total (${rows.length})`, "", "", m(t.receive), m(t.pay), balanceDrCr(t.net, m)], empty: "No parties for these filters." },
  );
  pdf.summary([{ label: "Total receivable (In)", value: m(t.receive), tone: "good" }, { label: "Total payable (Out)", value: m(t.pay), tone: "bad" }, { label: t.net.gte(0) ? "Net receivable" : "Net payable", value: m(t.net.abs()), strong: true }], { title: "Summary" });
  const kind = show === "receivable" ? "Receivables" : show === "payable" ? "Payables" : "PartyBalances";
  return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, kind, todayStr()) };
}

/** Cash & bank balances now. */
export async function accountsPdf(): Promise<PdfResult> {
  const [profile, bals] = await Promise.all([getShopProfile(), accountBalances()]);
  const rows = bals.filter((b) => b.account.active || !b.balance.isZero());
  const pdf = await start(profile, { title: "Cash & Bank Summary", subtitle: `Balances as on ${fmtDateLong(todayStr())}`, date: todayStr() });
  const total = rows.reduce((a, b) => a.plus(b.balance), ZERO);
  pdf.table(
    [{ label: "Account", w: 200 }, { label: "Type", w: 80 }, { label: "Opening balance", w: 100, align: "right" }, { label: "Balance now", w: 110, align: "right" }],
    rows.map((b) => [b.account.name + (b.account.active ? "" : " (inactive)"), ACC_TYPE[b.account.type], m(b.account.openingBalance), m(b.balance)]),
    { total: ["Total", "", m(rows.reduce((a, b) => a.plus(D(b.account.openingBalance)), ZERO)), m(total)] },
  );
  const byType = new Map<string, Decimal>();
  for (const b of rows) byType.set(ACC_TYPE[b.account.type], (byType.get(ACC_TYPE[b.account.type]) ?? ZERO).plus(b.balance));
  pdf.summary([...[...byType.entries()].map(([k, v]) => ({ label: k, value: m(v) })), { label: "Total cash & bank", value: m(total), strong: true }], { title: "By type" });
  return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, "CashBank", todayStr()) };
}

/** Party statement: one combined ledger (sales, purchases, receipts, payments) with filters. */
export async function statementPdf(partyId: number, sp: SP = {}): Promise<PdfResult> {
  const from = isDateStr(sp.from) ? sp.from : undefined, to = isDateStr(sp.to) ? sp.to : undefined;
  const kind = sp.kind && sp.kind in LEDGER_KINDS ? (sp.kind as LedgerKind) : "";
  const [s, bal] = await Promise.all([partyStatement(partyId, undefined, { from, to, kind }).catch(() => null), partyBalances(undefined, { ids: [partyId] })]);
  if (!s || !bal[0]) throw new NotFound("That party was not found.");
  const b = bal[0];
  const profile = await getShopProfile();
  // The period exactly as chosen on the statement screen; "All dates" when no dates were chosen
  const firstEntry = s.rows[0]?.date;
  const period = from || to ? `${from ? pdfDate(from) : firstEntry ? pdfDate(firstEntry) : "Beginning"} to ${pdfDate(to ?? todayStr())}` : "All dates";
  const pdf = await start(profile, { title: "Party Statement", date: todayStr(), subtitle: `Statement Period: ${period}${kind ? ` · ${LEDGER_KINDS[kind]}s only` : ""}` });
  const p = s.party;
  pdf.boxes([
    { title: "Party", lines: [p.name, p.contactPerson ?? "", [p.address, p.town].filter(Boolean).join(", "), p.phone ? `Mobile: ${p.phone}` : "", p.email ?? ""].filter(Boolean) },
    {
      title: "Statement period",
      lines: [period, `Opening balance: ${balanceDrCr(s.broughtForward, m)}`, `Closing balance: ${balanceDrCr(s.endBalance, m)}`],
    },
  ]);
  pdf.table(
    [{ label: "Date", w: 52 }, { label: "Txn no.", w: 52 }, { label: "Type", w: 50 }, { label: "Description", w: 148 }, { label: "Debit (Out)", w: 68, align: "right" }, { label: "Credit (In)", w: 68, align: "right" }, { label: "Balance", w: 82, align: "right" }],
    [
      [from ? pdfDate(from) : "", "", "", from ? "Opening balance (brought forward)" : "Opening balance", "", "", balanceDrCr(s.broughtForward, m)],
      ...s.rows.map((r) => [pdfDate(r.date), r.ref, LEDGER_KINDS[r.kind], (r.cancelled ? "CANCELLED · " : "") + r.text, r.debit.isZero() ? "" : m(r.debit), r.credit.isZero() ? "" : m(r.credit), balanceDrCr(r.balance, m)]),
      [to ? pdfDate(to) : "", "", "", "Closing balance", "", "", balanceDrCr(s.endBalance, m)],
    ],
    { total: ["", "", "", s.filtered ? "Total for the period" : "Total", m(s.totalDebit), m(s.totalCredit), balanceDrCr(s.endBalance, m)], empty: "No entries in this period" },
  );
  pdf.summary(
    [
      { label: "Opening balance", value: balanceDrCr(s.broughtForward, m) },
      { label: "Debit (Out) in the period", value: m(s.totalDebit) },
      { label: "Credit (In) in the period", value: m(s.totalCredit) },
      { label: "Closing balance", value: balanceDrCr(s.endBalance, m), strong: true },
    ],
    { title: `Period: ${period}` },
  );
  const t = b.totals;
  pdf.summary(
    [
      { label: "Total sales", value: m(t.sales) },
      { label: "Total purchases", value: m(t.purchases) },
      { label: "Total received", value: m(t.receipts.plus(t.paidAtSale)) },
      { label: "Total paid", value: m(t.payments.plus(t.paidAtPurchase)) },
      { label: "Receivable (In)", value: m(b.receive), tone: "good" },
      { label: "Payable (Out)", value: m(b.pay), tone: "bad" },
      { label: b.balance.gte(0) ? "Net receivable" : "Net payable", value: m(b.balance.abs()), strong: true },
    ],
    { title: "Account summary (all dates, balance now)" },
  );
  pdf.paragraph(
    "How to read",
    `Debit (Out): goods ${profile.shopName} sold to you or money we paid you. Credit (In): money you paid us or goods you supplied. Balance "Dr" is receivable (In) for ${profile.shopName}; "Cr" is payable (Out) by ${profile.shopName}.`,
  );
  return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, "PartyStatement", p.name + (from || to ? `_${from ?? "start"}_to_${to ?? todayStr()}` : "")) };
}

/** Cash / bank day book for a period. */
export async function accountBookPdf(accountId: number, sp: SP): Promise<PdfResult> {
  const { from, to } = range(sp);
  const b = await accountBook(accountId, from, to).catch(() => null);
  if (!b) throw new NotFound("That account was not found.");
  const profile = await getShopProfile();
  const tin = b.rows.reduce((a, r) => a.plus(r.inAmt), ZERO), tout = b.rows.reduce((a, r) => a.plus(r.outAmt), ZERO);
  const kind = b.account.type === "CASH" ? "Cash Book" : b.account.type === "UPI" ? "UPI Book" : "Bank Book";
  const pdf = await start(profile, { title: kind, subtitle: `${b.account.name} · ${periodText(from, to)}` });
  pdf.details([["Account", accLabel(b.account)], ["Period", periodText(from, to)]]);
  pdf.table(
    [{ label: "Date", w: 58 }, { label: "Ref", w: 62 }, { label: "Details", w: 210 }, { label: "In", w: 75, align: "right" }, { label: "Out", w: 75, align: "right" }, { label: "Balance", w: 80, align: "right" }],
    [["", "", "Opening balance", "", "", m(b.opening)], ...b.rows.map((r) => [pdfDate(r.date), r.ref, r.text, r.inAmt.isZero() ? "" : m(r.inAmt), r.outAmt.isZero() ? "" : m(r.outAmt), m(r.balance)])],
    { total: ["", "", "Closing balance", m(tin), m(tout), m(b.closing)] },
  );
  pdf.summary([{ label: "Opening balance", value: m(b.opening) }, { label: "+ Money in", value: m(tin), tone: "good" }, { label: "− Money out", value: m(tout), tone: "bad" }, { label: "Closing balance", value: m(b.closing), strong: true }], { title: "Cash flow" });
  return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, kind.replace(/\s/g, ""), `${b.account.name}_${rangeSuffix(from, to)}`) };
}

// ---------------------------------------------------------------------------------------------
// Reports screen (every tab), with its filters
// ---------------------------------------------------------------------------------------------

function reportCell(c: Col, v: unknown) {
  if (v === null || v === undefined || v === "") return "";
  if (c.kind === "money") return m(v as Decimal);
  if (c.kind === "qty") return q(v as Decimal);
  if (c.kind === "pct") return D(v as Decimal).toFixed(1) + "%";
  if (c.kind === "date") return isDateStr(v) ? pdfDate(v) : String(v);
  if (typeof v === "boolean") return v ? "Yes" : "";
  return String(v);
}
function colWidth(c: Col) {
  if (c.kind === "money") return 72;
  if (c.kind === "qty") return 50;
  if (c.kind === "pct") return /^wholesale/.test(c.key) ? 54 : 46;
  if (c.kind === "date") return 62;
  if (/narration|details|text|customer|product|name|item|party/i.test(c.key)) return 120;
  return 75;
}

const REPORT_FILE: Record<string, string> = { wholesalepay: "WholesaleByPayment",
  groups: "GroupWiseReport",
  register: "SalesRegister",
  customers: "PartyWiseWholesale",
  ledger: "PartyLedger",
  receivable: "Receivables",
  payable: "Payables",
  partysales: "PartyWiseSales",
  partypurchases: "PartyWisePurchases",
  partyreceipts: "ReceiptsByParty",
  partypayments: "PaymentsByParty",
  invoices: "InvoiceWiseReceipts",
  payrecord: "CreditPaymentRecord",
  daily: "DailySalesReport",
  monthly: "MonthlySummary",
  products: "ProfitByItem",
  profit: "SalesProfitReport",
  stock: "StockReport",
  outstanding: "PartyOutstanding",
  expenses: "ExpenseReport",
};

export async function reportPdf(sp: SP): Promise<PdfResult> {
  const key = sp.report && sp.report in REPORTS ? sp.report : "groups";
  if (key === "salesmonthly") return monthlySalesPdf(sp);
  const { from, to } = range(sp, key === "monthly" ? todayStr().slice(0, 4) + "-01-01" : key === "payrecord" ? payRecordFrom(todayStr()) : undefined);
  const group = Number(sp.group) || undefined;
  const item = Number(sp.item) || undefined;
  const usesChannel = key === "groups" || key === "register" || key === "profit";
  const profitTab = key === "profit";
  const pay = key === "wholesalepay" ? parsePayWay(sp.pay) : undefined;
  const by = parseProfitView(sp.by);
  const cost = parseCostFilter(sp.cost);
  const itemQ = sp.itemq?.trim().slice(0, 60) || undefined;
  const channel = usesChannel && (sp.channel === "RETAIL" || sp.channel === "WHOLESALE") ? sp.channel : undefined;
  const period = sp.period === "day" || sp.period === "month" || sp.period === "year" ? sp.period : "total";
  const [profile, rep, gName, iName] = await Promise.all([
    getShopProfile(),
    buildReport(key, { from, to, group, item, period, channel, q: sp.q || undefined, party: Number(sp.party) || undefined, kind: sp.kind && sp.kind in LEDGER_KINDS ? (sp.kind as LedgerKind) : undefined, ...(profitTab ? { by, cost, itemQ } : {}), pays: parsePayShow(sp.pays), pay }),
    groupName(group),
    item ? db.product.findUnique({ where: { id: item }, select: { name: true } }).then((p) => p?.name ?? "") : "",
  ]);
  const name = REPORTS[key as keyof typeof REPORTS];
  const balancesAt = key === "outstanding" || key === "receivable" || key === "payable";
  const asAt = key === "stock" || balancesAt;
  const title = profitTab ? `Sales Profit Report (${PROFIT_VIEWS[by]})` : pay ? `Wholesale Parties: ${PAY_WAYS[pay]}` : key === "wholesalepay" ? "Wholesale by Payment Report" : key === "payrecord" ? "Credit Payment Record" : key === "groups" ? `${item ? "Item" : "Group-wise"} Stock & Sales Report` : key === "daily" ? "Daily Sales & Profit Report" : key === "monthly" ? "Monthly Summary Report" : key === "outstanding" ? "Party Outstanding Report" : key === "receivable" ? "Receivable Report" : key === "payable" ? "Payable Report" : key === "ledger" ? "Party Ledger" : key === "stock" ? "Stock & Valuation Report" : `${name} Report`;
  const pdf = await start(profile, { title, subtitle: rep.title, landscape: rep.columns.length > 8, date: asAt ? to : undefined });
  const usesGroup = key === "groups" || key === "products" || key === "stock" || key === "register";
  pdf.details([
    [asAt ? "As at" : "Period", asAt ? pdfDate(to) : periodText(from, to)],
    ...(PARTY_REPORTS.includes(key) && sp.q ? ([["Search", sp.q]] as [string, string][]) : []),
    ...(usesGroup ? ([["Group", gName || "All groups"]] as [string, string][]) : []),
    ...(item ? ([["Item", iName]] as [string, string][]) : []),
    ...(usesChannel ? ([["Sales", channel === "RETAIL" ? "Retail only" : channel === "WHOLESALE" ? "Wholesale only" : "Retail + wholesale"]] as [string, string][]) : []),
    ...(profitTab ? ([["Party", (await partyName(Number(sp.party) || undefined)) || "All"], ["Item", itemQ ?? "All"], ["Cost", cost ? COST_FILTERS[cost] : "All sales"], ["Internal", "Contains cost and margin. Not for customers."]] as [string, string][]) : []),
    ...(key === "groups" ? ([["Show", period === "day" ? "Daily" : period === "month" ? "Monthly" : period === "year" ? "Yearly" : "Period total"]] as [string, string][]) : []),
  ]);
  if (rep.summary?.length) pdf.summary(rep.summary.map((x) => ({ label: x.label, value: x.value, tone: x.tone === "good" ? ("good" as const) : x.tone === "bad" ? ("bad" as const) : undefined, strong: x.label === "Gross profit" })), { title: "Summary" });
  if (rep.note) pdf.paragraph("Profit incomplete", rep.note);
  renderReport(pdf, rep);
  const suffix = asAt ? to : rangeSuffix(from, to);
  return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, REPORT_FILE[key] ?? "Report", suffix) };
}

export function renderReport(pdf: BrandedPdf, rep: Report) {
  const cols = rep.columns.map((c) => ({ label: c.label || " ", w: colWidth(c), align: c.kind === "money" || c.kind === "qty" || c.kind === "pct" ? ("right" as const) : undefined }));
  pdf.table(
    cols,
    rep.rows.map((r) => rep.columns.map((c) => reportCell(c, r[c.key]))),
    { total: rep.total ? rep.columns.map((c) => reportCell(c, rep.total![c.key])) : undefined, empty: "No records for this period." },
  );
}

// ---------------------------------------------------------------------------------------------
// Monthly Sales & Margin (retail + wholesale) and the day-end totals of a month
// ---------------------------------------------------------------------------------------------

const RETAIL_RGB = rgb(9 / 255, 70 / 255, 125 / 255);
const WHOLESALE_RGB = rgb(214 / 255, 122 / 255, 40 / 255);
const monthSuffix = (m: string) => monthLabel(m).replace(/\s+/g, "");
const shortMoney = (v: number) => (Math.abs(v) >= 1e7 ? `${(v / 1e7).toFixed(1)}Cr` : Math.abs(v) >= 1e5 ? `${(v / 1e5).toFixed(1)}L` : Math.abs(v) >= 1e3 ? `${(v / 1e3).toFixed(0)}k` : String(Math.round(v)));

/** /api/pdf?doc=salesmonthly&month=2026-11&months=12 */
export async function monthlySalesPdf(sp: SP): Promise<PdfResult> {
  const month = isMonthStr(sp.month) ? sp.month : todayStr().slice(0, 7);
  const months = parseMonths(sp.months);
  const [profile, rep, rows] = await Promise.all([getShopProfile(), buildReport("salesmonthly", { from: todayStr(), to: todayStr(), month, months }), monthlySales(month, months)]);
  const pdf = await start(profile, { title: "Monthly Sales & Margin Report", subtitle: rep.title, landscape: true });
  pdf.details([
    ["Months", `${monthLabel(rows[rows.length - 1].month)} to ${monthLabel(month)} (${months})`],
    ["Sales", "Retail + wholesale (day-end totals and invoices)"],
    ["Margin", "Sales − cost entered; Cost pending sales are never counted as profit"],
    ["Internal", "Contains cost and margin. Not for customers."],
  ]);
  if (rep.summary?.length) pdf.summary(rep.summary.map((x) => ({ label: x.label, value: x.value, tone: x.tone === "good" ? ("good" as const) : undefined })), { title: "Summary", width: 330 });
  if (rep.note) pdf.paragraph("Margin incomplete", rep.note);
  const chrono = [...rows].reverse();
  pdf.barChart(
    chrono.map((r) => ({ label: monthShort(r.month), values: [r.retail.sales.toNumber(), r.wholesale.sales.toNumber()] })),
    [
      { name: "Retail sales", color: RETAIL_RGB },
      { name: "Wholesale sales", color: WHOLESALE_RGB },
    ],
    { title: "Retail vs wholesale sales by month", height: 130, fmt: shortMoney },
  );
  renderReport(pdf, rep);
  return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, "MonthlySalesReport", monthSuffix(month)) };
}

/** /api/pdf?doc=dayend&channel=RETAIL|WHOLESALE&month=2026-11: every day-end total of that month. */
export async function dayEndPdf(sp: SP): Promise<PdfResult> {
  const channel = sp.channel === "WHOLESALE" ? "WHOLESALE" : "RETAIL";
  const month = isMonthStr(sp.month) ? sp.month : todayStr().slice(0, 7);
  const from = `${month}-01`, to = monthEnd(from);
  const [profile, vs] = await Promise.all([
    getShopProfile(),
    db.voucher.findMany({
      where: { type: "SALE", status: "ACTIVE", channel, date: { gte: toDate(from), lte: toDate(to) }, note: channel === "RETAIL" ? RETAIL_DAY_END_NOTE : { startsWith: WHOLESALE_DAY_END_NOTE } },
      orderBy: [{ date: "asc" }, { id: "asc" }],
      select: { number: true, date: true, amount: true, paidAmount: true, note: true, valueLines: { select: { sales: true, cost: true, costEntered: true, group: { select: { name: true } } } } },
    }),
  ]);
  const name = channel === "RETAIL" ? "Retail" : "Wholesale";
  let sales = ZERO, costed = ZERO, cost = ZERO, pending = ZERO;
  const rows = vs.map((v) => {
    const s = v.valueLines.reduce((a, l) => a.plus(D(l.sales)), ZERO);
    const done = v.valueLines.every((l) => l.costEntered);
    const c = done ? v.valueLines.reduce((a, l) => a.plus(D(l.cost)), ZERO) : null;
    sales = sales.plus(s);
    if (c) {
      costed = costed.plus(s);
      cost = cost.plus(c);
    } else pending = pending.plus(s);
    const margin = c ? s.minus(c) : null;
    return [pdfDate(fromDate(v.date)), v.number, v.valueLines.map((l) => l.group.name).join(", "), m(s), c ? m(c) : "Pending", margin ? m(margin) : "Pending", margin && !s.isZero() ? `${margin.div(s).times(100).toFixed(1)}%` : "", channel === "WHOLESALE" ? wholesaleNotes(v.note) : ""];
  });
  const margin = costed.minus(cost);
  const pdf = await start(profile, { title: `${name} Day-End Sales`, subtitle: `${name} day-end totals for ${monthLabel(month)}`, landscape: false });
  pdf.details([
    ["Month", monthLabel(month)],
    ["Days entered", String(vs.length)],
    ["Internal", "Contains cost and margin. Not for customers."],
  ]);
  pdf.summary(
    [
      { label: `${name} sales`, value: m(sales), strong: true },
      { label: "Cost entered", value: costed.isZero() ? "–" : m(cost) },
      { label: "Margin", value: costed.isZero() ? "–" : m(margin), tone: "good" },
      { label: "Margin %", value: costed.isZero() ? "–" : `${margin.div(costed).times(100).toFixed(1)}%${pending.isZero() ? "" : " (on sales with cost)"}` },
      ...(pending.isZero() ? [] : [{ label: "Cost pending", value: m(pending), tone: "bad" as const }]),
    ],
    { title: "Month total" },
  );
  if (!pending.isZero()) pdf.paragraph("Margin incomplete", `${m(pending)} of these sales have no cost or margin entered. They are counted in sales but not in the margin.`);
  pdf.table(
    [
      { label: "Date", w: 62 },
      { label: "No.", w: 52 },
      { label: "Group", w: 70 },
      { label: "Sales", w: 72, align: "right" },
      { label: "Cost", w: 66, align: "right" },
      { label: "Margin", w: 66, align: "right" },
      { label: "Margin %", w: 44, align: "right" },
      { label: channel === "WHOLESALE" ? "Notes" : " ", w: channel === "WHOLESALE" ? 100 : 8 },
    ],
    rows,
    { total: ["Total", "", "", m(sales), costed.isZero() ? "" : m(cost), costed.isZero() ? "" : m(margin), "", ""], empty: `No ${name.toLowerCase()} day-end totals in ${monthLabel(month)}.` },
  );
  return { bytes: await pdf.save(), filename: pdfFileName(profile.shopName, `${name}Sales`, monthSuffix(month)) };
}
