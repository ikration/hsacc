import { getUser } from "@/lib/auth";
import { dailyReport } from "@/lib/daily-report";
import { dailyReportPdf } from "@/lib/daily-report-pdf";
import { isDateStr, todayStr } from "@/lib/dates";
import { getSettings } from "@/lib/settings";
import { pdfFileName } from "@/lib/pdf/profile";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!(await getUser())) return new Response("Please log in", { status: 401 });
  const date = new URL(req.url).searchParams.get("date") ?? todayStr();
  if (!isDateStr(date)) return new Response("Choose a valid date", { status: 400 });
  if (date > todayStr()) return new Response("That date is in the future", { status: 400 });
  try {
    const pdf = await dailyReportPdf(await dailyReport(date));
    const name = pdfFileName((await getSettings()).shopName, "DailyReport", date);
    return new Response(Buffer.from(pdf), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" },
    });
  } catch (e) {
    console.error(e);
    return new Response("Could not make the report. Please try again.", { status: 500 });
  }
}
