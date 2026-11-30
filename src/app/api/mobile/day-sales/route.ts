import { preflight, withEditor, withUser } from "@/lib/mobile-api";
import { createDayEndSale } from "@/lib/mobile-vouchers";

export const OPTIONS = preflight;
/** Day-end retail total from the app: one amount and margin for the whole day's counter sales. */
export const POST = withEditor(async (req) => createDayEndSale(await req.json()));
