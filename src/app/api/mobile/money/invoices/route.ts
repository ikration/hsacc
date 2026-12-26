import { preflight, withUser } from "@/lib/mobile-api";
import { unpaidInvoices } from "@/lib/mobile-vouchers";

export const OPTIONS = preflight;
/** ?party=ID[&receipt=ID]: the party's unpaid invoices, to settle a receipt against. */
export const GET = withUser(async (req) => unpaidInvoices(req.url));
