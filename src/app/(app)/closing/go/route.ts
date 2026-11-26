import { NextResponse } from "next/server";
import { isDateStr, todayStr } from "@/lib/dates";
export function GET(req: Request) {
  const d = new URL(req.url).searchParams.get("d");
  return NextResponse.redirect(new URL(`/closing/${isDateStr(d) ? d : todayStr()}`, req.url));
}
