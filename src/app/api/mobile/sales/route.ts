import { preflight, withUser } from "@/lib/mobile-api";
import { createSale, listVouchers } from "@/lib/mobile-vouchers";

export const OPTIONS = preflight;
export const GET = withUser(async (req) => listVouchers("SALE", req.url));
export const POST = withUser(async (req, user) => createSale(user, await req.json()));
