import { preflight, withEditor, withUser } from "@/lib/mobile-api";
import { changeSaleType, voucherDetail } from "@/lib/mobile-vouchers";

export const OPTIONS = preflight;
export const GET = withUser(async (_req, _user, ctx: { params: Promise<{ id: string }> }) => voucherDetail("SALE", parseInt((await ctx.params).id, 10) || 0));
/** { channel: "RETAIL" | "WHOLESALE" }: changes only the sale's type. */
export const POST = withEditor(async (req, _user, ctx: { params: Promise<{ id: string }> }) => changeSaleType(parseInt((await ctx.params).id, 10) || 0, await req.json()));
