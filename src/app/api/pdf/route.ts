// One endpoint for every PDF in the portal. All of them use the shared template in src/lib/pdf.
//   /api/pdf?doc=voucher&id=12                    sales/purchase invoice, payment/receipt/expense/transfer voucher, stock adjustment
//   /api/pdf?doc=sales|purchases|money|expenses&from=&to=&…   lists with the screen's filters
//   /api/pdf?doc=report&report=groups&from=&to=&… any Reports tab with its filters
//   /api/pdf?doc=stock&date=&group=&…  /api/pdf?doc=product&id=   stock report, item stock movement
//   /api/pdf?doc=parties&show=&q=   /api/pdf?doc=statement&party=&from=&to=&kind=   party balances, party statement
//   /api/pdf?doc=accounts   /api/pdf?doc=book&account=&from=&to=       cash & bank
import { getUser } from "@/lib/auth";
import * as P from "@/lib/pdf/documents";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!(await getUser())) return new Response("Please log in", { status: 401 });
  const sp = Object.fromEntries(new URL(req.url).searchParams);
  const id = Number(sp.id) || 0;
  try {
    let r: P.PdfResult;
    switch (sp.doc) {
      case "voucher": r = await P.voucherPdf(id); break;
      case "sales": r = await P.salesListPdf(sp); break;
      case "purchases": r = await P.purchasesListPdf(sp); break;
      case "money": r = await P.moneyListPdf(sp); break;
      case "expenses": r = await P.expensesListPdf(sp); break;
      case "stock": r = await P.stockPdf(sp); break;
      case "product": r = await P.productMovementPdf(id, sp); break;
      case "parties": r = await P.partiesPdf(sp); break;
      case "statement": r = await P.statementPdf(Number(sp.party) || id, sp); break;
      case "accounts": r = await P.accountsPdf(); break;
      case "book": r = await P.accountBookPdf(Number(sp.account) || id, sp); break;
      case "report": r = await P.reportPdf(sp); break;
      default: return new Response("Unknown document", { status: 400 });
    }
    return new Response(Buffer.from(r.bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${sp.inline === "1" ? "inline" : "attachment"}; filename="${r.filename.replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(r.filename)}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof P.NotFound) return new Response(e.message, { status: 404 });
    console.error(e);
    return new Response(e instanceof Error && /Unknown report/.test(e.message) ? "Unknown report" : "Could not make the PDF. Please try again.", { status: 500 });
  }
}
