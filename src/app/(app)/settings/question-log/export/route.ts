import { getUser } from "@/lib/auth";
import { todayStr } from "@/lib/dates";
import { questionCsv, readFilter } from "@/lib/ai/question-log";

/** The question log as a CSV file (owner only). */
export async function GET(req: Request) {
  const me = await getUser();
  if (me?.role !== "OWNER") return new Response("Only the owner can download the question log.", { status: me ? 403 : 401 });
  const csv = await questionCsv(readFilter(Object.fromEntries(new URL(req.url).searchParams)));
  return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="shop-agent-questions-${todayStr()}.csv"`, "Cache-Control": "no-store" } });
}
