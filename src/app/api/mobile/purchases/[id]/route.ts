import { preflight, withUser } from "@/lib/mobile-api";
import { voucherDetail } from "@/lib/mobile-vouchers";

export const OPTIONS = preflight;
export const GET = withUser(async (_req, _user, ctx: { params: Promise<{ id: string }> }) => voucherDetail("PURCHASE", parseInt((await ctx.params).id, 10) || 0));
