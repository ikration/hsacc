import { preflight, withEditor, withUser } from "@/lib/mobile-api";
import { createReturn, returnSource } from "@/lib/mobile-vouchers";

export const OPTIONS = preflight;
/** ?kind=sale|purchase&of=<id>: what can still be returned from that sale or purchase. */
export const GET = withUser(async (req) => {
  const u = new URL(req.url);
  return returnSource(u.searchParams.get("kind") === "purchase" ? "PURCHASE" : "SALE", parseInt(u.searchParams.get("of") ?? "", 10) || 0);
});
/** Saves a sales return or purchase return. */
export const POST = withEditor(async (req) => createReturn(await req.json()));
