import { preflight, withEditor } from "@/lib/mobile-api";
import { changeSettlement } from "@/lib/mobile-vouchers";

export const OPTIONS = preflight;
/** { settle: [{ saleId, amount }] }: changes only which invoices a saved receipt was for. */
export const POST = withEditor(async (req, _user, ctx: { params: Promise<{ id: string }> }) => changeSettlement(parseInt((await ctx.params).id, 10) || 0, await req.json()));
