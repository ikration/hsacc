import { NextResponse } from "next/server";
import { db } from "@/lib/db";
const BASE = { SALE: "/sales", PURCHASE: "/purchases", RECEIPT: "/money", PAYMENT: "/money", EXPENSE: "/expenses", TRANSFER: "/accounts/transfer", ADJUSTMENT: "/stock/adjust", OPENING_STOCK: "/stock/adjust" } as const;
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const v = await db.voucher.findUnique({ where: { id: Number((await params).id) }, select: { id: true, type: true } });
  return NextResponse.redirect(new URL(v ? `${BASE[v.type]}/${v.id}` : "/history", req.url));
}
