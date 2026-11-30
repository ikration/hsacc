import { preflight, withEditor, withUser } from "@/lib/mobile-api";
import { createMoney, listVouchers } from "@/lib/mobile-vouchers";

export const OPTIONS = preflight;
/** ?type=RECEIPT (customer receipts) or ?type=PAYMENT (supplier payments). */
export const GET = withUser(async (req) => listVouchers(new URL(req.url).searchParams.get("type") === "PAYMENT" ? "PAYMENT" : "RECEIPT", req.url));
export const POST = withEditor(async (req) => createMoney(await req.json()));
