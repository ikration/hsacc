// Picks the PDF for /api/pdf?doc=… (portal) and /api/mobile/pdf?doc=… (Android app): one list, so
// the app can download exactly the same branded PDFs as the portal.
import * as P from "./documents";

export const PDF_DOCS = ["voucher", "sales", "purchases", "money", "expenses", "stock", "product", "parties", "statement", "accounts", "book", "report", "salesmonthly", "dayend"] as const;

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
    default: return null;
  }
}
