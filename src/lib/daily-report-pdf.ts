// Draws the daily report as exactly 4 A4 pages with pdf-lib, under the shared shop header and footer.
import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { getShopProfile, type ShopProfile } from "./pdf/profile";
import { drawShopHeader, drawFooter, embedFonts, embedLogo, footerHeight, nowStamp } from "./pdf/template";
import type { DailyReport, FlowSide } from "./daily-report";
import { fmtMoney, ZERO, type Decimal } from "./num";

const W = 595.28, H = 841.89, M = 40;
const NAVY = rgb(9 / 255, 70 / 255, 125 / 255), INK = rgb(0.12, 0.14, 0.18), MUTE = rgb(0.42, 0.45, 0.5), LINE = rgb(0.85, 0.87, 0.9), TINT = rgb(0.93, 0.95, 0.98), BAD = rgb(0.75, 0.1, 0.1);

/** Lowest y a table may reach (above the footer, which can hold the shop's footer note). */
let BOTTOM = M + 30;

type Col = { title: string; w: number; right?: boolean };
type Cell = string;

class Pg {
  y = 0;
  constructor(public page: PDFPage, public f: PDFFont, public b: PDFFont) {}
  text(s: string, x: number, y: number, size: number, opts: { bold?: boolean; color?: ReturnType<typeof rgb>; right?: number } = {}) {
    const font = opts.bold ? this.b : this.f;
    const tx = opts.right !== undefined ? opts.right - font.widthOfTextAtSize(s, size) : x;
    this.page.drawText(s, { x: tx, y, size, font, color: opts.color ?? INK });
  }
  fit(s: string, w: number, size: number, bold = false) {
    const font = bold ? this.b : this.f;
    if (font.widthOfTextAtSize(s, size) <= w) return s;
    let t = s;
    while (t.length > 1 && font.widthOfTextAtSize(t + "…", size) > w) t = t.slice(0, -1);
    return t + "…";
  }
  /** Font size (down to 6) at which the text fits the width. */
  sizeFor(s: string, w: number, size: number, bold = false) {
    const font = bold ? this.b : this.f;
    let z = size;
    while (z > 6 && font.widthOfTextAtSize(s, z) > w) z -= 0.25;
    return z;
  }
  hr(y: number, color = LINE, thick = 0.6) {
    this.page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: thick, color });
  }
}

function wrap(font: PDFFont, s: string, size: number, w: number) {
  const out: string[] = [];
  let cur = "";
  for (const word of s.split(" ")) {
    const t = cur ? cur + " " + word : word;
    if (font.widthOfTextAtSize(t, size) > w && cur) {
      out.push(cur);
      cur = word;
    } else cur = t;
  }
  if (cur) out.push(cur);
  return out;
}

function header(p: Pg, date: string, title: string, sub: string | undefined, shop: ShopProfile, logo: Awaited<ReturnType<typeof embedLogo>>) {
  const [y, m, d] = date.split("-");
  const top = drawShopHeader(p.page, { f: p.f, b: p.b }, shop, logo);
  p.text("DAILY REPORT", M, top - 12, 14, { bold: true, color: NAVY });
  p.text(`Date: ${d}-${m}-${y}`, 0, top - 10, 10, { bold: true, right: W - M });
  p.text(title, M, top - 32, 12.5, { bold: true });
  let ty = top - 46;
  if (sub)
    for (const line of wrap(p.f, sub, 9, W - 2 * M)) {
      p.text(line, M, ty, 9, { color: MUTE });
      ty -= 12;
    }
  p.y = ty - 6;
}

/** Table that always fits the space left on the page: rows get smaller, then the rest are summarised. */
function table(p: Pg, cols: Col[], rows: Cell[][], total: Cell[] | null, empty: string, bottom = BOTTOM) {
  const totalW = cols.reduce((a, c) => a + c.w, 0);
  const scale = (W - 2 * M) / totalW;
  const xs: number[] = [];
  let x = M;
  for (const c of cols) {
    xs.push(x);
    x += c.w * scale;
  }
  const colW = (i: number) => cols[i].w * scale - 8;
  const rowsAvail = (h: number) => Math.floor((p.y - bottom - 22 - (total ? h + 4 : 0)) / h);
  let rh = 18, size = 9;
  while (rows.length > rowsAvail(rh) && rh > 11) {
    rh -= 1;
    size = Math.max(6.5, size - 0.4);
  }
  const cap = rowsAvail(rh);
  let shown = rows;
  let more = 0;
  if (rows.length > cap) {
    shown = rows.slice(0, cap - 1);
    more = rows.length - shown.length;
  }
  // head
  p.page.drawRectangle({ x: M, y: p.y - 16, width: W - 2 * M, height: 18, color: TINT });
  cols.forEach((c, i) => {
    const z = p.sizeFor(c.title, colW(i), 8.5, true);
    p.text(p.fit(c.title, colW(i), z, true), xs[i] + 4, p.y - 11, z, { bold: true, color: MUTE, right: c.right ? xs[i] + cols[i].w * scale - 4 : undefined });
  });
  p.y -= 18;
  if (!rows.length) {
    p.text(empty, M + 4, p.y - 14, 9.5, { color: MUTE });
    p.y -= 24;
  }
  for (const r of shown) {
    r.forEach((s, i) => {
      const z = p.sizeFor(s, colW(i), size);
      p.text(p.fit(s, colW(i), z), xs[i] + 4, p.y - rh + (rh - size) / 2 + 1.5, z, { right: cols[i].right ? xs[i] + cols[i].w * scale - 4 : undefined });
    });
    p.y -= rh;
    p.hr(p.y);
  }
  if (more) {
    p.text(`… and ${more} more (see the portal for the full list)`, M + 4, p.y - rh + 4, size, { color: MUTE });
    p.y -= rh;
  }
  if (total) {
    p.hr(p.y, INK, 1);
    p.y -= 2;
    total.forEach((s, i) => {
      const z = p.sizeFor(s, colW(i), 9.5, true);
      p.text(p.fit(s, colW(i), z, true), xs[i] + 4, p.y - 14, z, { bold: true, right: cols[i].right ? xs[i] + cols[i].w * scale - 4 : undefined });
    });
    p.y -= 20;
  }
}

const r = (v: Decimal) => fmtMoney(v);

const pctOf = (p: Decimal | null, sales: Decimal) => (p === null || sales.isZero() ? "–" : p.div(sales).times(100).toFixed(1) + "%");

function retailPage(p: Pg, d: DailyReport["retail"]) {
  const t = d.total;
  table(
    p,
    [{ title: "Group", w: 75 }, { title: "Item", w: 80 }, { title: "Qty × price", w: 85 }, { title: "Narration", w: 95 }, { title: "Sales value", w: 72, right: true }, { title: "Cost", w: 68, right: true }, { title: "Gross profit", w: 68, right: true }, { title: "Margin", w: 44, right: true }],
    d.rows.map((x) => [x.group, x.item, x.qtyPrice, x.narration, r(x.sales), x.cost === null ? "Pending" : r(x.cost), x.profit === null ? "–" : r(x.profit), pctOf(x.profit, x.sales)]),
    d.rows.length ? ["Total", "", "", "", r(t.sales), t.profit === null ? "Pending" : r(t.cost), t.profit === null ? "–" : r(t.profit), pctOf(t.profit, t.costedSales)] : null,
    "No retail sales recorded for this date.",
  );
  pendingNote(p, t.pendingSales);
}

function wholesalePage(p: Pg, d: DailyReport["wholesale"]) {
  const t = d.total;
  table(
    p,
    [{ title: "Customer", w: 70 }, { title: "Group", w: 44 }, { title: "Item", w: 54 }, { title: "Qty × price", w: 50 }, { title: "Narration", w: 58 }, { title: "Sales value", w: 64, right: true }, { title: "Cost", w: 62, right: true }, { title: "Profit", w: 58, right: true }, { title: "Margin", w: 40, right: true }, { title: "Received", w: 60, right: true }, { title: "Due", w: 58, right: true }],
    d.rows.map((x) => [x.customer, x.group, x.item, x.qtyPrice, x.narration, r(x.sales), x.cost === null ? "Pending" : r(x.cost), x.profit === null ? "–" : r(x.profit), pctOf(x.profit, x.sales), x.received === null ? "" : r(x.received), x.outstanding === null ? "" : r(x.outstanding)]),
    d.rows.length ? ["Total", "", "", "", "", r(t.sales), t.profit === null ? "Pending" : r(t.cost), t.profit === null ? "–" : r(t.profit), pctOf(t.profit, t.costedSales), r(t.received), r(t.outstanding)] : null,
    "No wholesale sales recorded for this date.",
  );
  pendingNote(p, t.pendingSales);
}

/**
 * The day's sales at a glance, at the top of page 1: retail and wholesale sales with their share of
 * the day (%), cost, gross profit and margin % (profit ÷ sales with a cost entered).
 */
function daySummary(p: Pg, d: DailyReport) {
  const day = d.retail.total.sales.plus(d.wholesale.total.sales);
  const share = (v: Decimal) => (day.isZero() ? "–" : v.div(day).times(100).toFixed(1) + "%");
  const line = (label: string, t: DailyReport["retail"]["total"]) => [label, r(t.sales), share(t.sales), t.profit === null ? (t.sales.isZero() ? "–" : "Pending") : r(t.cost), t.profit === null ? "–" : r(t.profit), pctOf(t.profit, t.costedSales)];
  const rt = d.retail.total, wt = d.wholesale.total;
  const profit = rt.profit === null && wt.profit === null ? null : (rt.profit ?? ZERO).plus(wt.profit ?? ZERO);
  const costed = rt.costedSales.plus(wt.costedSales);
  p.text("Day summary", M, p.y - 2, 11, { bold: true, color: NAVY });
  p.y -= 10;
  table(
    p,
    [{ title: "Sales", w: 110 }, { title: "Sales value", w: 90, right: true }, { title: "Share of day", w: 72, right: true }, { title: "Cost", w: 84, right: true }, { title: "Gross profit", w: 84, right: true }, { title: "Margin %", w: 64, right: true }],
    [line("Retail", rt), line("Wholesale", wt)],
    ["Total", r(day), day.isZero() ? "–" : "100%", profit === null ? (day.isZero() ? "–" : "Pending") : r(rt.cost.plus(wt.cost)), profit === null ? "–" : r(profit), pctOf(profit, costed)],
    "",
  );
  p.y -= 10;
  p.text("Retail sales lines", M, p.y - 2, 11, { bold: true, color: NAVY });
  p.y -= 10;
}

/** Top of page 2: how the day's wholesale was sold, in cash, in bank / UPI or on credit. */
function wholesalePaySummary(p: Pg, w: DailyReport["wholesalePay"]) {
  if (w.billed.isZero() && w.cash.isZero() && w.bank.isZero() && w.credit.isZero()) return;
  const share = (v: Decimal) => (w.billed.isZero() ? "–" : v.div(w.billed).times(100).toFixed(1) + "%");
  const cols: [string, Decimal][] = [["Cash", w.cash], ["Bank / UPI", w.bank], ["On credit", w.credit]];
  if (!w.unknown.isZero()) cols.push(["Cash / bank not recorded", w.unknown]);
  p.text("Wholesale by payment", M, p.y - 2, 11, { bold: true, color: NAVY });
  p.y -= 10;
  table(
    p,
    [{ title: "Sold in", w: 80 }, ...cols.map(([title]) => ({ title, w: 100, right: true })), { title: w.freight.isZero() ? "Total" : "Total with freight", w: 100, right: true }],
    [["Amount", ...cols.map(([, v]) => r(v)), r(w.billed)], ["Share", ...cols.map(([, v]) => share(v)), w.billed.isZero() ? "–" : "100%"]],
    null,
    "",
  );
  p.y -= 14;
  p.text("Wholesale sales lines", M, p.y - 2, 11, { bold: true, color: NAVY });
  p.y -= 10;
}

/** Under a sales table: how much of the day's sales has no cost entered yet. */
function pendingNote(p: Pg, pending: Decimal) {
  if (pending.isZero()) return;
  p.text(`Cost pending on ${r(pending)} of sales: profit and margin above are for the sales with cost entered only.`, M, p.y - 10, 8, { color: BAD });
  p.y -= 18;
}

function summaryBox(p: Pg, rows: [string, string][], title?: string) {
  const h = rows.length * 17 + (title ? 22 : 8);
  p.page.drawRectangle({ x: M, y: p.y - h, width: (W - 2 * M) / 2, height: h, borderColor: LINE, borderWidth: 0.8 });
  let y = p.y;
  if (title) {
    p.text(title, M + 8, y - 15, 10, { bold: true, color: NAVY });
    y -= 20;
  } else y -= 6;
  for (const [k, v] of rows) {
    p.text(k, M + 8, y - 12, 9.5);
    p.text(v, 0, y - 12, 9.5, { bold: true, right: M + (W - 2 * M) / 2 - 8 });
    y -= 17;
  }
  p.y -= h + 12;
}

function flowTable(p: Pg, title: string, s: FlowSide, closingLabel: string) {
  const L = M, R = W / 2 + 6, half = W / 2 - M - 10;
  const block = (x: number, head: string, lines: [string, Decimal][], totalLabel: string, total: Decimal) => {
    let y = p.y;
    p.page.drawRectangle({ x, y: y - 16, width: half, height: 18, color: TINT });
    p.text(head, x + 6, y - 11, 9, { bold: true, color: NAVY });
    y -= 18;
    for (const [k, v] of lines) {
      p.text(k, x + 6, y - 12, 9);
      p.text(r(v), 0, y - 12, 9, { right: x + half - 6 });
      y -= 16;
      p.page.drawLine({ start: { x, y }, end: { x: x + half, y }, thickness: 0.5, color: LINE });
    }
    p.text(totalLabel, x + 6, y - 13, 9.5, { bold: true });
    p.text(r(total), 0, y - 13, 9.5, { bold: true, right: x + half - 6 });
    return y - 20;
  };
  p.text(title, M, p.y - 2, 11.5, { bold: true });
  p.y -= 12;
  const ins: [string, Decimal][] = [["Retail sales received", s.inRetail], ["Wholesale sales received", s.inWholesale]];
  if (!s.inClosing.isZero()) ins.push(["Sales received (daily closing)", s.inClosing]);
  ins.push(["Customer receipts", s.inCustomer], ["Other receipts", s.inOther]);
  const outs: [string, Decimal][] = [["Supplier payments", s.outSupplier], ["Expenses", s.outExpense], ["Other payments", s.outOther]];
  const inTotal = s.totalIn.minus(s.transferIn), outTotal = s.totalOut.minus(s.transferOut);
  const word = title.split(" ")[0];
  const y1 = block(L, `${word} In`, ins, "Total in", inTotal);
  const y2 = block(R, `${word} Out`, outs, "Total out", outTotal);
  p.y = Math.min(y1, y2) - 4;
  const lines: [string, string][] = [
    ["Opening balance", r(s.opening)],
    ["+ Total in", r(inTotal)],
    ["− Total out", r(outTotal)],
  ];
  if (!s.transferIn.isZero() || !s.transferOut.isZero()) lines.push(["Transfers in / out (not income or expense)", `${r(s.transferIn)} / ${r(s.transferOut)}`]);
  lines.push([closingLabel, r(s.closing)]);
  summaryBox(p, lines);
  if (!s.expected.eq(s.closing)) {
    p.text(`Check: opening + in − out = ${r(s.expected)}, which does not match the closing balance. Difference ${r(s.closing.minus(s.expected))}.`, M, p.y + 2, 8.5, { color: BAD });
    p.y -= 12;
  }
}

export async function dailyReportPdf(d: DailyReport): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const shop = await getShopProfile();
  const { f, b } = await embedFonts(doc);
  const logo = await embedLogo(doc, shop);
  BOTTOM = M + footerHeight(f, shop, W - 2 * M) + 6;
  const [y, m, dd] = d.date.split("-");
  doc.setTitle(`${shop.shopName} Daily Report ${dd}-${m}-${y}`);
  doc.setAuthor(shop.shopName);
  const pages = [0, 1, 2, 3].map(() => new Pg(doc.addPage([W, H]), f, b));

  // 1. Retail
  header(pages[0], d.date, "Retail Sales", "The day's retail (counter) sales as entered, by group, item and narration. Share = part of the day's total sales; margin % = gross profit ÷ sales with a cost entered.", shop, logo);
  daySummary(pages[0], d);
  retailPage(pages[0], d.retail);

  // 2. Wholesale
  header(pages[1], d.date, "Wholesale Sales", "Each customer's goods by group, item and narration. Received and due (outstanding) are per sale, shown on its first line. Cash and bank are what was paid with the sale; money received later is on page 3.", shop, logo);
  wholesalePaySummary(pages[1], d.wholesalePay);
  wholesalePage(pages[1], d.wholesale);

  // 3. Receipts
  const p3 = pages[2];
  header(p3, d.date, "Payment Receipts", "Money received from customers against their balance. Money taken at the time of a sale is on pages 1, 2 and 4, not here.", shop, logo);
  const t = d.receiptTotals;
  const rowsNeeded = 5 * 17 + 8 + 12;
  table(
    p3,
    [{ title: "Date", w: 62 }, { title: "Customer", w: 130 }, { title: "Ref no.", w: 78 }, { title: "Method", w: 90 }, { title: "Amount", w: 86, right: true }, { title: "Remarks", w: 120 }],
    d.receipts.map((x) => [`${dd}-${m}-${y}`, x.party, x.ref, `${x.method} (${x.account})`, r(x.amount), x.remarks]),
    d.receipts.length ? ["Total", "", "", "", r(t.total), ""] : null,
    "No payment receipts for this date.",
    BOTTOM + rowsNeeded,
  );
  p3.y -= 4;
  summaryBox(p3, [["Cash receipts", r(t.cash)], ["Bank receipts", r(t.bank)], ["Customer receipts", r(t.customer)], ["Other receipts", r(t.other)], ["Total receipts", r(t.total)]], "Receipt totals");

  // 4. Cash flow
  const p4 = pages[3];
  header(p4, d.date, "Cash Flow & Bank Summary", "Money in and out of cash and bank (including UPI) for the day. Credit sales are not money in; transfers are shown apart.", shop, logo);
  flowTable(p4, "Cash Summary", d.flow.cash, "Closing cash balance");
  p4.y -= 6;
  flowTable(p4, "Bank Summary", d.flow.bank, "Closing bank balance");
  p4.y -= 2;
  p4.text(d.reconciled ? "Reconciled: opening + money in − money out equals the closing balance for cash and bank." : "Not reconciled: see the check lines above.", M, p4.y, 9, { bold: true, color: d.reconciled ? NAVY : BAD });

  const stamp = nowStamp();
  pages.forEach((p, i) => drawFooter(p.page, { f, b }, shop, i + 1, pages.length, stamp));
  return doc.save();
}
