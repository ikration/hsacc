import "server-only";
// Helpers for the Android app's API (/api/mobile/*). The app signs in with the same users and
// sessions as the portal and saves through the same server actions, so there is one database
// and one set of business rules.
import { NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { getUser, type CurrentUser } from "./auth";
import { db } from "./db";
import { D, ZERO, type Decimal } from "./num";
import { partyEffect } from "./ledger";

const LOCAL_ORIGIN = /^(https?|capacitor):\/\/localhost(:\d+)?$/;

/** The app's web view runs on https://localhost; nothing else may call these endpoints from a browser. */
export function corsHeaders(origin: string | null): Record<string, string> {
  if (!origin || !LOCAL_ORIGIN.test(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function json(req: Request, body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { ...corsHeaders(req.headers.get("origin")), "Cache-Control": "no-store" } });
}

function errorText(e: unknown) {
  if (e instanceof z.ZodError) return e.issues[0]?.message ?? "Please check the form";
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return "That entry already exists.";
  if (e instanceof Error) return e.message;
  return "Something went wrong";
}

/** Runs an API handler for a signed-in user; turns errors into { error } JSON. */
export function withUser<C>(fn: (req: Request, user: CurrentUser, ctx: C) => Promise<unknown>) {
  return async (req: Request, ctx: C) => {
    try {
      const user = await getUser();
      if (!user) return json(req, { error: "Please log in again." }, 401);
      return json(req, await fn(req, user, ctx));
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 400;
      if (!(e instanceof ApiError) && !(e instanceof z.ZodError)) console.error("mobile api", e);
      return json(req, { error: errorText(e) }, status);
    }
  };
}

export const preflight = (req: Request) => new NextResponse(null, { status: 204, headers: corsHeaders(req.headers.get("origin")) });

export const num = (d: Decimal | Prisma.Decimal | null | undefined) => (d == null ? 0 : Number(d.toString()));

export function payStatus(status: string, amount: Decimal, paid: Decimal) {
  if (status !== "ACTIVE") return "Cancelled";
  if (amount.lte(0) || paid.gte(amount)) return "Paid";
  if (paid.gt(0)) return "Part paid";
  return "Unpaid";
}

/** Current balance of a few parties (+ they owe us, - we owe them), same rules as the portal's partyBalances. */
export async function balancesFor(ids: number[]) {
  const out = new Map<number, Decimal>();
  if (!ids.length) return out;
  const [parties, vouchers, credits] = await Promise.all([
    db.party.findMany({ where: { id: { in: ids } }, select: { id: true, openingBalance: true } }),
    db.voucher.groupBy({
      by: ["partyId", "type"],
      where: { status: "ACTIVE", partyId: { in: ids }, type: { in: ["RECEIPT", "PAYMENT", "PURCHASE", "SALE"] } },
      _sum: { amount: true, paidAmount: true },
    }),
    db.$queryRaw<{ partyId: number; amount: Prisma.Decimal }[]>`
      SELECT "partyId", SUM("amount") AS amount FROM "DayCredit" WHERE "partyId" = ANY(${ids}::int[]) GROUP BY "partyId"`,
  ]);
  for (const p of parties) out.set(p.id, D(p.openingBalance));
  const add = (id: number, v: Decimal) => out.set(id, (out.get(id) ?? ZERO).plus(v));
  for (const v of vouchers) add(v.partyId!, partyEffect(v.type, D(v._sum.amount ?? 0), D(v._sum.paidAmount ?? 0)));
  for (const c of credits) add(c.partyId, D(c.amount));
  return out;
}

/** Calls a portal server action with the JSON it expects; throws its error message if it refuses. */
export async function callAction(action: (s: undefined, fd: FormData) => Promise<{ error?: string } | undefined>, data: unknown) {
  const fd = new FormData();
  fd.set("data", JSON.stringify(data));
  const r = await action(undefined, fd);
  if (r?.error) throw new ApiError(400, r.error);
}

export const clientKeyS = z.string().regex(/^[A-Za-z0-9-]{16,64}$/, "Missing entry key; please try again.");
export const dateS = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date");
export const optText = (max = 300) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
