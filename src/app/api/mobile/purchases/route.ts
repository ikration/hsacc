import { preflight, withEditor, withUser } from "@/lib/mobile-api";
import { createPurchase, listVouchers } from "@/lib/mobile-vouchers";

export const OPTIONS = preflight;
export const GET = withUser(async (req) => listVouchers("PURCHASE", req.url));
export const POST = withEditor(async (req) => createPurchase(await req.json()));
