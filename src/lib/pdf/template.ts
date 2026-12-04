// The one PDF layout used by every export in the portal: shop header (logo + business details) on
// every page, document title block, detail boxes, tables that break across pages with their column
// headings repeated, totals, the shop's footer note and page numbers.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, rgb, degrees, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import type { ShopProfile } from "./profile";
import { TZ } from "../dates";
import { DISCLAIMER } from "./disclaimer";

export { DISCLAIMER };

export const NAVY = rgb(9 / 255, 70 / 255, 125 / 255);
export const ORANGE = rgb(214 / 255, 122 / 255, 40 / 255);
export const INK = rgb(0.12, 0.14, 0.18);
export const MUTE = rgb(0.42, 0.45, 0.5);
export const LINE = rgb(0.84, 0.86, 0.9);
export const TINT = rgb(0.94, 0.96, 0.985);
export const BAD = rgb(0.75, 0.1, 0.1);

const A4: [number, number] = [595.28, 841.89];
export const MARGIN = 36;

let fontCache: Promise<[Uint8Array, Uint8Array]> | null = null;
/** DejaVu Sans (regular, bold): has the ₹ sign. */
export function fontFiles() {
  const dir = path.join(process.cwd(), "src/lib/fonts");
  fontCache ??= Promise.all([readFile(path.join(dir, "DejaVuSans.ttf")), readFile(path.join(dir, "DejaVuSans-Bold.ttf"))]);
  return fontCache;
}

export function wrapText(font: PDFFont, s: string, size: number, w: number): string[] {
  const out: string[] = [];
  for (const para of String(s ?? "").split(/\r?\n/)) {
    let cur = "";
    for (const word0 of para.split(/\s+/).filter(Boolean)) {
      let word = word0;
      // a single word wider than the column is broken into pieces
      while (font.widthOfTextAtSize(word, size) > w && word.length > 1) {
        let i = word.length - 1;
        while (i > 1 && font.widthOfTextAtSize(word.slice(0, i), size) > w) i--;
        if (cur) {
          out.push(cur);
          cur = "";
        }
        out.push(word.slice(0, i));
        word = word.slice(i);
      }
      const t = cur ? cur + " " + word : word;
      if (cur && font.widthOfTextAtSize(t, size) > w) {
        out.push(cur);
        cur = word;
      } else cur = t;
    }
    out.push(cur);
  }
  while (out.length > 1 && out[out.length - 1] === "") out.pop();
  return out;
}

/** dd-mm-yyyy from "YYYY-MM-DD" or a Date. */
export function pdfDate(s: string | Date | null | undefined) {
  if (!s) return "";
  const str = typeof s === "string" ? s : s.toISOString().slice(0, 10);
  const m = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : str;
}

export function nowStamp() {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date()).map((x) => [x.type, x.value]),
  );
  return `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute}`;
}

export type PdfCol = { label: string; w: number; align?: "right" | "center"; /** shrink to fit instead of wrapping */ nowrap?: boolean };
export type InfoBox = { title: string; lines: string[] };
export type SummaryRow = { label: string; value: string; strong?: boolean; tone?: "bad" | "good" };

type Fonts = { f: PDFFont; b: PDFFont };
const DATE_RE = /^\d{2}-\d{2}-\d{4}$/;

/** Business detail lines shown under the shop name. */
function profileLines(p: ShopProfile) {
  const join = (xs: (string | false)[]) => xs.filter(Boolean).join("   ·   ");
  return {
    address: p.shopAddress.trim(),
    contact: join([p.shopPhone.trim() && `Phone: ${p.shopPhone.trim()}`, p.shopWhatsapp.trim() && `WhatsApp: ${p.shopWhatsapp.trim()}`]),
    web: join([p.shopEmail.trim() && `Email: ${p.shopEmail.trim()}`, p.shopWebsite.trim() && `Web: ${p.shopWebsite.trim()}`]),
    gst: p.shopGst.trim() ? `GSTIN: ${p.shopGst.trim()}` : "",
    other: p.shopOther.trim(),
  };
}

/**
 * Draws the standard shop header at the top of a page and returns the y just below it.
 * Shared by every PDF (including the 4-page daily report).
 */
export function drawShopHeader(page: PDFPage, fonts: Fonts, profile: ShopProfile, logo: PDFImage | null): number {
  const { width: W, height: H } = page.getSize();
  const top = H - MARGIN;
  let textX = MARGIN;
  let logoBottom = top;
  if (logo) {
    const maxW = 132, maxH = 58;
    const s = Math.min(maxW / logo.width, maxH / logo.height);
    const w = logo.width * s, h = logo.height * s;
    page.drawImage(logo, { x: MARGIN, y: top - h, width: w, height: h });
    textX = MARGIN + w + 16;
    logoBottom = top - h;
  }
  const textW = W - MARGIN - textX;
  const { f, b } = fonts;
  let y = top - 14;
  let nameSize = 17;
  while (nameSize > 11 && b.widthOfTextAtSize(profile.shopName, nameSize) > textW) nameSize -= 0.5;
  page.drawText(profile.shopName, { x: textX, y, size: nameSize, font: b, color: NAVY });
  y -= 14;
  const L = profileLines(profile);
  const size = 8.6;
  for (const [s, bold] of [[L.address, false], [L.contact, false], [L.web, false], [L.gst, true], [L.other, false]] as const) {
    if (!s) continue;
    for (const line of wrapText(bold ? b : f, s, size, textW).slice(0, 3)) {
      page.drawText(line, { x: textX, y, size, font: bold ? b : f, color: bold ? INK : MUTE });
      y -= 11;
    }
  }
  const bottom = Math.min(logoBottom, y + 6) - 8;
  page.drawLine({ start: { x: MARGIN, y: bottom }, end: { x: W - MARGIN, y: bottom }, thickness: 1.6, color: NAVY });
  page.drawLine({ start: { x: MARGIN, y: bottom - 3 }, end: { x: W - MARGIN, y: bottom - 3 }, thickness: 0.7, color: ORANGE });
  return bottom - 14;
}

/** Footer note lines (wrapped), shared with the daily report. */
export function footerNoteLines(font: PDFFont, profile: ShopProfile, width: number) {
  return profile.shopFooter.trim() ? wrapText(font, profile.shopFooter.trim(), 7.4, width).slice(0, 3) : [];
}

const DISCLAIMER_SIZE = 6.8;
/** Height the disclaimer line adds under the rest of the footer. */
const DISCLAIMER_H = 10;

/**
 * Footer on one page: shop note, generated time, "Page x of y" when there is more than one page,
 * and the disclaimer line centred underneath everything.
 */
export function drawFooter(page: PDFPage, fonts: Fonts, profile: ShopProfile, n: number, total: number, stamp: string) {
  const { width: W } = page.getSize();
  const note = footerNoteLines(fonts.f, profile, W - 2 * MARGIN);
  const base = MARGIN + DISCLAIMER_H;
  const dw = fonts.f.widthOfTextAtSize(DISCLAIMER, DISCLAIMER_SIZE);
  page.drawText(DISCLAIMER, { x: (W - dw) / 2, y: MARGIN, size: DISCLAIMER_SIZE, font: fonts.f, color: MUTE });
  let y = base + 12 + note.length * 9.2;
  page.drawLine({ start: { x: MARGIN, y: y + 2 }, end: { x: W - MARGIN, y: y + 2 }, thickness: 0.6, color: LINE });
  y -= 8;
  for (const line of note) {
    page.drawText(line, { x: MARGIN, y, size: 7.4, font: fonts.f, color: MUTE });
    y -= 9.2;
  }
  page.drawText(`${profile.shopName} · Generated ${stamp} · Amounts in INR (₹)`, { x: MARGIN, y: base, size: 7.4, font: fonts.f, color: MUTE });
  if (total > 1) {
    const s = `Page ${n} of ${total}`;
    page.drawText(s, { x: W - MARGIN - fonts.b.widthOfTextAtSize(s, 8), y: base, size: 8, font: fonts.b, color: MUTE });
  }
}

export function footerHeight(font: PDFFont, profile: ShopProfile, width: number) {
  return 12 + footerNoteLines(font, profile, width).length * 9.2 + 14 + DISCLAIMER_H;
}

export async function embedLogo(doc: PDFDocument, profile: ShopProfile): Promise<PDFImage | null> {
  if (!profile.logo) return null;
  try {
    return profile.logo.type === "png" ? await doc.embedPng(profile.logo.bytes) : await doc.embedJpg(profile.logo.bytes);
  } catch {
    return null; // a damaged upload must never stop the PDF
  }
}

export async function embedFonts(doc: PDFDocument): Promise<Fonts> {
  doc.registerFontkit(fontkit);
  const [fr, fb] = await fontFiles();
  return { f: await doc.embedFont(fr, { subset: true }), b: await doc.embedFont(fb, { subset: true }) };
}

export type DocOptions = {
  /** e.g. "Sales Invoice", "Sales Report" */
  title: string;
  /** Document number, shown at the top right (invoice / voucher number). */
  number?: string;
  /** Document date (YYYY-MM-DD), shown at the top right. */
  date?: string;
  /** One line under the title, e.g. the period. */
  subtitle?: string;
  landscape?: boolean;
  /** Draws "CANCELLED" across every page. */
  cancelled?: boolean;
};

export class BrandedPdf {
  pages: PDFPage[] = [];
  page!: PDFPage;
  y = 0;
  W: number;
  H: number;
  private bottom: number;

  private constructor(
    public doc: PDFDocument,
    public fonts: Fonts,
    public profile: ShopProfile,
    private logo: PDFImage | null,
    public opts: DocOptions,
  ) {
    [this.W, this.H] = opts.landscape ? [A4[1], A4[0]] : A4;
    this.bottom = MARGIN + footerHeight(fonts.f, profile, this.W - 2 * MARGIN) + 6;
  }

  static async create(profile: ShopProfile, opts: DocOptions) {
    const doc = await PDFDocument.create();
    const fonts = await embedFonts(doc);
    const logo = await embedLogo(doc, profile);
    doc.setTitle(`${profile.shopName} ${opts.title}${opts.number ? " " + opts.number : ""}`);
    doc.setAuthor(profile.shopName);
    doc.setCreator(`${profile.shopName} portal`);
    const p = new BrandedPdf(doc, fonts, profile, logo, opts);
    p.addPage(true);
    return p;
  }

  get f() {
    return this.fonts.f;
  }
  get b() {
    return this.fonts.b;
  }
  /** Usable width between the margins. */
  get cw() {
    return this.W - 2 * MARGIN;
  }

  text(s: string, x: number, y: number, size: number, o: { bold?: boolean; color?: RGB; right?: number; center?: number } = {}) {
    const font = o.bold ? this.b : this.f;
    const w = font.widthOfTextAtSize(s, size);
    const tx = o.right !== undefined ? o.right - w : o.center !== undefined ? o.center - w / 2 : x;
    this.page.drawText(s, { x: tx, y, size, font, color: o.color ?? INK });
  }

  private addPage(first = false) {
    this.page = this.doc.addPage([this.W, this.H]);
    this.pages.push(this.page);
    this.y = drawShopHeader(this.page, this.fonts, this.profile, this.logo);
    const o = this.opts;
    const right = this.W - MARGIN;
    if (first) {
      const title = o.title.toUpperCase();
      let size = 15;
      while (size > 10 && this.b.widthOfTextAtSize(title, size) > this.cw - 190) size -= 0.5;
      this.text(title, MARGIN, this.y - 12, size, { bold: true, color: NAVY });
      let ry = this.y - 9;
      if (o.number) {
        this.text(`No. ${o.number}`, 0, ry, 10.5, { bold: true, right });
        ry -= 13;
      }
      if (o.date) this.text(`Date: ${pdfDate(o.date)}`, 0, ry, 9.5, { right, color: INK });
      let y = this.y - 26;
      if (o.subtitle)
        for (const line of wrapText(this.f, o.subtitle, 9, this.cw - 190)) {
          this.text(line, MARGIN, y, 9, { color: MUTE });
          y -= 11;
        }
      this.y = Math.min(y, ry - 6) - 6;
    } else {
      this.text(`${o.title}${o.number ? " · " + o.number : ""} (continued)`, MARGIN, this.y - 9, 9, { bold: true, color: MUTE });
      this.y -= 20;
    }
  }

  /** Starts a new page when less than h points are left. */
  ensure(h: number) {
    if (this.y - h < this.bottom) {
      this.addPage();
      return true;
    }
    return false;
  }

  gap(h = 8) {
    this.y -= h;
  }

  heading(s: string) {
    this.ensure(40);
    this.text(s, MARGIN, this.y - 11, 11, { bold: true, color: NAVY });
    this.y -= 18;
  }

  /** Label/value pairs in a grid: dates, period, filters, references. */
  details(pairs: [string, string][], columns = this.opts.landscape ? 4 : 3) {
    const items = pairs.filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== "");
    if (!items.length) return;
    const colW = this.cw / columns;
    for (let i = 0; i < items.length; i += columns) {
      const row = items.slice(i, i + columns);
      const wrapped = row.map(([, v]) => wrapText(this.b, String(v), 9, colW - 10).slice(0, 4));
      const h = 12 + Math.max(...wrapped.map((w) => w.length)) * 11 + 4;
      this.ensure(h);
      row.forEach(([k], j) => {
        const x = MARGIN + j * colW;
        this.text(k.toUpperCase(), x, this.y - 8, 6.8, { bold: true, color: MUTE });
        wrapped[j].forEach((line, li) => this.text(line, x, this.y - 19 - li * 11, 9, { bold: true }));
      });
      this.y -= h;
    }
    this.y -= 4;
  }

  /** Bordered boxes side by side (bill to, payment details...). First line of each is bold. */
  boxes(list: InfoBox[]) {
    if (!list.length) return;
    const gap = 10;
    const w = (this.cw - gap * (list.length - 1)) / list.length;
    const wrapped = list.map((bx) => bx.lines.filter(Boolean).flatMap((l, i) => wrapText(i === 0 ? this.b : this.f, l, 9, w - 16).map((t) => ({ t, bold: i === 0 }))));
    const h = 22 + Math.max(1, ...wrapped.map((x) => x.length)) * 11.5 + 6;
    this.ensure(h);
    list.forEach((bx, i) => {
      const x = MARGIN + i * (w + gap);
      this.page.drawRectangle({ x, y: this.y - h, width: w, height: h, borderColor: LINE, borderWidth: 0.8 });
      this.page.drawRectangle({ x, y: this.y - 17, width: w, height: 17, color: TINT });
      this.text(bx.title.toUpperCase(), x + 8, this.y - 12, 7.5, { bold: true, color: NAVY });
      wrapped[i].forEach((l, j) => this.text(l.t, x + 8, this.y - 31 - j * 11.5, 9, { bold: l.bold }));
    });
    this.y -= h + 12;
  }

  /**
   * Table that flows over as many pages as needed. Long text wraps inside its cell (nothing is cut
   * off); numbers shrink to fit. Column headings repeat at the top of every page.
   */
  table(cols: PdfCol[], rows: string[][], o: { total?: string[]; empty?: string; size?: number } = {}) {
    const size = o.size ?? (cols.length > 10 ? 7.2 : cols.length > 7 ? 7.8 : 8.6);
    const lh = size * 1.25;
    const totalW = cols.reduce((a, c) => a + c.w, 0);
    const widths = cols.map((c) => (c.w / totalW) * this.cw);
    const xs = widths.map((_, i) => MARGIN + widths.slice(0, i).reduce((a, b) => a + b, 0));
    const pad = 4;
    const headSize = Math.max(6.5, size - 0.6);
    // heading words are never split: the heading gets smaller until its longest word fits
    const headSizes = cols.map((c, i) => {
      let z = headSize;
      const longest = Math.max(...c.label.split(/\s+/).map((w) => this.b.widthOfTextAtSize(w, 1)));
      while (z > 5.5 && longest * z > widths[i] - 2 * pad) z -= 0.25;
      return z;
    });
    const headLines = cols.map((c, i) => wrapText(this.b, c.label, headSizes[i], widths[i] - 2 * pad));
    const headH = Math.max(...headLines.map((l) => l.length)) * (headSize * 1.2) + 9;

    const drawHead = () => {
      this.page.drawRectangle({ x: MARGIN, y: this.y - headH, width: this.cw, height: headH, color: NAVY });
      cols.forEach((c, i) =>
        headLines[i].forEach((line, j) => {
          const y = this.y - 5 - headSize - j * headSize * 1.2 + 1;
          const right = xs[i] + widths[i] - pad;
          this.text(line, xs[i] + pad, y, headSizes[i], { bold: true, color: rgb(1, 1, 1), right: c.align === "right" ? right : undefined, center: c.align === "center" ? xs[i] + widths[i] / 2 : undefined });
        }),
      );
      this.y -= headH;
    };

    const layout = (r: string[], bold: boolean) => {
      const font = bold ? this.b : this.f;
      return cols.map((c, i) => {
        const s = r[i] ?? "";
        const w = widths[i] - 2 * pad;
        if (c.align === "right" || c.align === "center" || c.nowrap || DATE_RE.test(s)) {
          let z = size;
          while (z > 5.5 && font.widthOfTextAtSize(s, z) > w) z -= 0.25;
          if (font.widthOfTextAtSize(s, z) <= w) return { lines: [s], z };
        }
        // a word is only split when it cannot fit even at a smaller size
        const longest = Math.max(0, ...s.split(/\s+/).map((x) => font.widthOfTextAtSize(x, 1)));
        let z = size;
        while (z > 6 && longest * z > w) z -= 0.25;
        return { lines: wrapText(font, s, z, w), z };
      });
    };

    const drawRow = (r: string[], kind: "row" | "total", zebra: boolean) => {
      const bold = kind === "total";
      const cells = layout(r, bold);
      const h = Math.max(1, ...cells.map((c) => c.lines.length)) * lh + 7;
      if (this.ensure(h + (kind === "total" ? 0 : 2))) drawHead();
      if (kind === "total") this.page.drawRectangle({ x: MARGIN, y: this.y - h, width: this.cw, height: h, color: TINT });
      else if (zebra) this.page.drawRectangle({ x: MARGIN, y: this.y - h, width: this.cw, height: h, color: rgb(0.985, 0.988, 0.995) });
      cells.forEach((c, i) =>
        c.lines.forEach((line, j) => {
          const y = this.y - 4 - size - j * lh + 1;
          this.text(line, xs[i] + pad, y, c.z, { bold, right: cols[i].align === "right" ? xs[i] + widths[i] - pad : undefined, center: cols[i].align === "center" ? xs[i] + widths[i] / 2 : undefined });
        }),
      );
      this.y -= h;
      this.page.drawLine({ start: { x: MARGIN, y: this.y }, end: { x: MARGIN + this.cw, y: this.y }, thickness: kind === "total" ? 1 : 0.5, color: kind === "total" ? INK : LINE });
    };

    this.ensure(headH + lh + 10);
    drawHead();
    if (!rows.length) {
      this.text(o.empty ?? "No records for the selected filters.", MARGIN + pad, this.y - 14, 9, { color: MUTE });
      this.y -= 22;
    }
    rows.forEach((r, i) => drawRow(r, "row", i % 2 === 1));
    if (o.total && rows.length) drawRow(o.total, "total", false);
    this.y -= 10;
  }

  /** Totals box on the right (subtotal, discount, grand total, paid, balance due). */
  summary(rows: SummaryRow[], o: { title?: string; width?: number } = {}) {
    if (!rows.length) return;
    const w = o.width ?? 250;
    const x = this.W - MARGIN - w;
    const rh = 17;
    const h = rows.length * rh + (o.title ? 18 : 0) + 6;
    this.ensure(h);
    this.page.drawRectangle({ x, y: this.y - h, width: w, height: h, borderColor: LINE, borderWidth: 0.8 });
    let y = this.y;
    if (o.title) {
      this.page.drawRectangle({ x, y: y - 17, width: w, height: 17, color: TINT });
      this.text(o.title.toUpperCase(), x + 8, y - 12, 7.5, { bold: true, color: NAVY });
      y -= 18;
    }
    y -= 3;
    for (const r of rows) {
      if (r.strong) this.page.drawRectangle({ x: x + 1, y: y - rh + 1, width: w - 2, height: rh - 1, color: TINT });
      const color = r.tone === "bad" ? BAD : r.tone === "good" ? rgb(0.1, 0.45, 0.2) : INK;
      this.text(r.label, x + 8, y - 12, 9, { bold: r.strong });
      this.text(r.value, 0, y - 12, r.strong ? 10 : 9, { bold: true, right: x + w - 8, color });
      y -= rh;
    }
    this.y -= h + 10;
  }

  /**
   * "Payment details" section for sales invoices: bank details and the payment QR from Settings,
   * side by side when the page is wide enough, one under the other otherwise. Kept whole on one
   * page (moves to the next page rather than running into the footer). Draws nothing when both
   * are switched off.
   */
  async paymentDetails() {
    const { bank, qr } = this.profile.payment;
    let img: PDFImage | null = null;
    if (qr) {
      try {
        img = qr.type === "png" ? await this.doc.embedPng(qr.bytes) : await this.doc.embedJpg(qr.bytes);
      } catch {
        img = null; // a damaged upload must never stop the PDF
      }
    }
    if (!bank && !img) return;

    const pad = 10, gap = 14, titleH = 20, subH = 16;
    // QR: about 36 mm square, never stretched (scaled to fit, aspect kept)
    const qrBox = 102;
    const qrW = 170;
    const sideBySide = !!bank && !!img && this.cw - 2 * pad - gap - qrW >= 220;

    // bank details: label / value rows; values wrap and are printed exactly as saved
    const bankRows = bank ? ([["Account holder name", bank.holder], ["Account number", bank.account], ["Bank name", bank.bank], ["IFSC code", bank.ifsc]] as const).filter(([, v]) => v.trim()) : [];
    const bankW = sideBySide ? this.cw - 2 * pad - gap - qrW : this.cw - 2 * pad;
    const labelW = 118;
    const bankLines = bankRows.map(([k, v]) => ({ k, lines: wrapText(this.b, v.trim(), 9.5, bankW - labelW) }));
    const bankH = bank ? subH + bankLines.reduce((a, r) => a + r.lines.length * 12 + 4, 0) : 0;

    let qrH = 0, iw = 0, ih = 0;
    const name = qr && img ? wrapText(this.b, qr.name.trim(), 8.5, qrW - 8).slice(0, 2) : [];
    if (img) {
      const s = Math.min(qrBox / img.width, qrBox / img.height);
      iw = img.width * s;
      ih = img.height * s;
      qrH = subH + ih + 6 + name.length * 10.5 + 11;
    }
    const bodyH = sideBySide ? Math.max(bankH, qrH) : bankH + (bank && img ? 10 : 0) + qrH;
    const h = titleH + pad + bodyH + pad;
    this.ensure(h + 6);
    const top = this.y, x0 = MARGIN;

    this.page.drawRectangle({ x: x0, y: top - h, width: this.cw, height: h, borderColor: LINE, borderWidth: 0.8 });
    this.page.drawRectangle({ x: x0, y: top - titleH, width: this.cw, height: titleH, color: TINT });
    this.text("PAYMENT DETAILS", x0 + pad, top - 13.5, 8.5, { bold: true, color: NAVY });

    const bodyTop = top - titleH - pad;
    const sub = (s: string, x: number, y: number, w: number, center = false) => {
      this.text(s, x, y - 9, 8, { bold: true, color: NAVY, center: center ? x + w / 2 : undefined });
      this.page.drawLine({ start: { x, y: y - 13 }, end: { x: x + w, y: y - 13 }, thickness: 0.5, color: LINE });
    };

    if (bank) {
      const bx = x0 + pad;
      sub("Bank details", bx, bodyTop, bankW);
      let y = bodyTop - subH;
      for (const r of bankLines) {
        this.text(r.k, bx, y - 10, 8.5, { color: MUTE });
        r.lines.forEach((line, i) => this.text(line, bx + labelW, y - 10 - i * 12, 9.5, { bold: true }));
        y -= r.lines.length * 12 + 4;
      }
    }
    if (img) {
      const qx = sideBySide ? x0 + this.cw - pad - qrW : x0 + pad;
      const qw = sideBySide ? qrW : this.cw - 2 * pad;
      const qTop = sideBySide || !bank ? bodyTop : bodyTop - bankH - 10;
      if (sideBySide) this.page.drawLine({ start: { x: qx - gap / 2, y: bodyTop }, end: { x: qx - gap / 2, y: bodyTop - bodyH }, thickness: 0.5, color: LINE });
      sub("Scan to Pay", qx, qTop, qw, true);
      const cx = qx + qw / 2;
      const iy = qTop - subH - ih;
      this.page.drawImage(img, { x: cx - iw / 2, y: iy, width: iw, height: ih });
      name.forEach((line, i) => this.text(line, 0, iy - 11 - i * 10.5, 8.5, { bold: true, center: cx }));
      this.text("Scan to Pay with any UPI app", 0, iy - 11 - name.length * 10.5, 7.5, { color: MUTE, center: cx });
    }
    this.y = top - h - 12;
  }

  /**
   * Simple grouped bar chart (e.g. retail vs wholesale per month), oldest group on the left.
   * Values are plain numbers; labels go under each group, a legend on top.
   */
  barChart(groups: { label: string; values: number[] }[], series: { name: string; color: RGB }[], o: { title?: string; height?: number; fmt?: (v: number) => string } = {}) {
    const h = o.height ?? 150;
    const legendH = 16;
    this.ensure(h + legendH + 34 + (o.title ? 18 : 0));
    if (o.title) this.heading(o.title);
    // legend
    let lx = MARGIN;
    for (const s of series) {
      this.page.drawRectangle({ x: lx, y: this.y - 9, width: 9, height: 9, color: s.color });
      this.text(s.name, lx + 13, this.y - 8.5, 8.5, { color: INK });
      lx += 13 + this.f.widthOfTextAtSize(s.name, 8.5) + 18;
    }
    this.y -= legendH;
    const max = Math.max(1, ...groups.flatMap((g) => g.values.map((v) => Math.max(0, v))));
    const axisW = 52;
    const x0 = MARGIN + axisW, w = this.cw - axisW, base = this.y - h;
    const fmt = o.fmt ?? ((v: number) => String(Math.round(v)));
    // grid lines: 0, 1/2, max
    for (const f of [0, 0.5, 1]) {
      const y = base + f * h;
      this.page.drawLine({ start: { x: x0, y }, end: { x: x0 + w, y }, thickness: f === 0 ? 0.8 : 0.4, color: f === 0 ? MUTE : LINE });
      this.text(fmt(max * f), 0, y - 3, 7, { right: x0 - 4, color: MUTE });
    }
    const n = Math.max(1, groups.length);
    const slot = w / n;
    const barW = Math.min(16, (slot * 0.72) / series.length);
    groups.forEach((g, i) => {
      const gx = x0 + i * slot + (slot - barW * series.length) / 2;
      g.values.forEach((v, j) => {
        const bh = Math.max(0, v) / max * h;
        if (bh > 0) this.page.drawRectangle({ x: gx + j * barW, y: base, width: barW - 1, height: bh, color: series[j].color });
      });
      let z = 7;
      while (z > 5 && this.f.widthOfTextAtSize(g.label, z) > slot - 2) z -= 0.25;
      this.text(g.label, 0, base - 10, z, { center: x0 + i * slot + slot / 2, color: MUTE });
    });
    this.y = base - 22;
  }

  /** A titled block of text, e.g. notes or terms & conditions. */
  paragraph(title: string, body: string) {
    if (!body.trim()) return;
    const lines = wrapText(this.f, body.trim(), 8.8, this.cw);
    this.ensure(16 + Math.min(lines.length, 4) * 11);
    this.text(title.toUpperCase(), MARGIN, this.y - 9, 7.5, { bold: true, color: NAVY });
    this.y -= 16;
    for (const line of lines) {
      this.ensure(11);
      this.text(line, MARGIN, this.y - 9, 8.8, { color: INK });
      this.y -= 11;
    }
    this.y -= 8;
  }

  /**
   * Signature lines at the bottom of a voucher. With `signed`, the shop's signature (Shop Profile)
   * is printed above the last line, the shop's side.
   */
  async signatures(labels: string[], opts: { signed?: boolean } = {}) {
    let sig: PDFImage | null = null;
    if (opts.signed && this.profile.signature) {
      try {
        const s = this.profile.signature;
        sig = s.type === "png" ? await this.doc.embedPng(s.bytes) : await this.doc.embedJpg(s.bytes);
      } catch {
        sig = null; // a damaged image must never stop the PDF
      }
    }
    const sigH = 54;
    this.ensure(sig ? 60 + sigH - 26 : 60);
    this.y -= sig ? 34 + sigH - 26 : 34;
    const w = 150;
    labels.forEach((l, i) => {
      const x = i === 0 ? MARGIN : this.W - MARGIN - w;
      if (sig && i === labels.length - 1) {
        // fitted into a box above the line, never stretched
        const s = Math.min((w - 20) / sig.width, sigH / sig.height);
        const iw = sig.width * s, ih = sig.height * s;
        this.page.drawImage(sig, { x: x + (w - iw) / 2, y: this.y + 2, width: iw, height: ih });
      }
      this.page.drawLine({ start: { x, y: this.y }, end: { x: x + w, y: this.y }, thickness: 0.7, color: MUTE });
      this.text(l, 0, this.y - 11, 8, { color: MUTE, center: x + w / 2 });
    });
    this.y -= 22;
  }

  async save(): Promise<Uint8Array> {
    const stamp = nowStamp();
    const n = this.pages.length;
    this.pages.forEach((p, i) => {
      if (this.opts.cancelled) {
        const s = "CANCELLED";
        const size = 80;
        const w = this.b.widthOfTextAtSize(s, size);
        p.drawText(s, { x: this.W / 2 - (w / 2) * Math.cos(Math.PI / 6), y: this.H / 2 - (w / 2) * Math.sin(Math.PI / 6), size, font: this.b, color: BAD, opacity: 0.12, rotate: degrees(30) });
      }
      drawFooter(p, this.fonts, this.profile, i + 1, n, stamp);
    });
    return this.doc.save();
  }
}
