// Picks the PDF for /api/pdf?doc=… (portal) and /api/mobile/pdf?doc=… (Android app): one list, so
// the app can download exactly the same branded PDFs as the portal.
import * as P from "./documents";
import { dailyReport } from "../daily-report";
import { dailyReportPdf } from "../daily-report-pdf";
import { isDateStr, todayStr } from "../dates";
import { getSettings } from "../settings";
import { pdfFileName } from "./profile";
import { db } from "../db";
import { formatPhone, waNumber } from "../phone";

export const PDF_DOCS = ["voucher", "sales", "purchases", "money", "expenses", "stock", "product", "parties", "statement", "accounts", "book", "report", "salesmonthly", "dayend", "dailyreport"] as const;

/** null when the document name is unknown. Throws P.NotFound for a missing record. */
export async function makePdf(sp: Record<string, string | undefined>): Promise<P.PdfResult | null> {
  const id = Number(sp.id) || 0;
  switch (sp.doc) {
    case "voucher": return P.voucherPdf(id);
    case "sales": return P.salesListPdf(sp);
    case "purchases": return P.purchasesListPdf(sp);
    case "money": return P.moneyListPdf(sp);
    case "expenses": return P.expensesListPdf(sp);
    case "stock": return P.stockPdf(sp);
    case "product": return P.productMovementPdf(id, sp);
    case "parties": return P.partiesPdf(sp);
    case "statement": return P.statementPdf(Number(sp.party) || id, sp);
    case "accounts": return P.accountsPdf();
    case "book": return P.accountBookPdf(Number(sp.account) || id, sp);
    case "report": return P.reportPdf(sp);
    case "salesmonthly": return P.monthlySalesPdf(sp);
    case "dayend": return P.dayEndPdf(sp);
    case "dailyreport": {
      // the 4-page Daily Report of one day (same as Dashboard → Download Daily Report)
      const today = todayStr();
      const date = isDateStr(sp.date) && sp.date <= today ? sp.date : today;
      const bytes = await dailyReportPdf(await dailyReport(date));
      return { bytes, filename: pdfFileName((await getSettings()).shopName, "DailyReport", date) };
    }
    default: return null;
  }
}

/** The party an entry or statement is about, with their WhatsApp (or mobile) number: where "Share on WhatsApp" offers to send it. */
export async function shareTo(sp: Record<string, string | undefined>): Promise<{ name: string; phone: string } | null> {
  const id = Number(sp.id) || 0;
  const select = { name: true, phone: true, whatsapp: true } as const;
  const p =
    sp.doc === "voucher" ? (await db.voucher.findUnique({ where: { id }, select: { party: { select } } }))?.party
    : sp.doc === "statement" ? await db.party.findUnique({ where: { id: Number(sp.party) || id }, select })
    : null;
  const phone = p && [p.whatsapp, p.phone].find((x) => waNumber(x));
  return p && phone ? { name: p.name, phone: formatPhone(phone)! } : null;
}
