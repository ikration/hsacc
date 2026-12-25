// One endpoint for every PDF in the portal. All of them use the shared template in src/lib/pdf.
//   /api/pdf?doc=voucher&id=12                    sales/purchase invoice, payment/receipt/expense/transfer voucher, stock adjustment
//   /api/pdf?doc=sales|purchases|money|expenses&from=&to=&…   lists with the screen's filters
//   /api/pdf?doc=report&report=groups&from=&to=&… any Reports tab with its filters
//   /api/pdf?doc=stock&date=&group=&…  /api/pdf?doc=product&id=   stock report, item stock movement
//   /api/pdf?doc=parties&show=&q=   /api/pdf?doc=statement&party=&from=&to=&kind=   party balances, party statement
//   /api/pdf?doc=accounts   /api/pdf?doc=book&account=&from=&to=       cash & bank
//   /api/pdf?doc=salesmonthly&month=2026-11&months=12   monthly sales & margin (retail + wholesale)
//   /api/pdf?doc=dayend&channel=RETAIL|WHOLESALE&month=2026-11   day-end totals of a month
import { getUser } from "@/lib/auth";
import * as P from "@/lib/pdf/documents";
import { makePdf, shareTo } from "@/lib/pdf/make";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!(await getUser())) return new Response("Please log in", { status: 401 });
  const sp = Object.fromEntries(new URL(req.url).searchParams);
  try {
    const [r, to] = await Promise.all([makePdf(sp), sp.share === "1" ? shareTo(sp) : null]);
    if (!r) return new Response("Unknown document", { status: 400 });
    return new Response(Buffer.from(r.bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${sp.inline === "1" ? "inline" : "attachment"}; filename="${r.filename.replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(r.filename)}`,
        // Share on WhatsApp: the party this is about
        ...(to ? { "X-Share-To": encodeURIComponent(JSON.stringify(to)) } : {}),
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof P.NotFound) return new Response(e.message, { status: 404 });
    console.error(e);
    return new Response(e instanceof Error && /Unknown report/.test(e.message) ? "Unknown report" : "Could not make the PDF. Please try again.", { status: 500 });
  }
}
