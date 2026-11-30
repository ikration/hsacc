import { balancesFor, num, preflight, withEditor, withUser } from "@/lib/mobile-api";
import { quickCreate } from "@/lib/quick-add";

export const OPTIONS = preflight;

/**
 * "+ Add" from the app's pickers: new item, group, customer or supplier (and, for the owner,
 * narration, ledger, category or account). Returns the saved record so the app selects it,
 * the existing one when that name is already there, or similar names to confirm first.
 */
export const POST = withEditor(async (req, user) => {
  const body = (await req.json()) as { kind?: string };
  const r = await quickCreate(user, body);
  if (r.ok && (body.kind === "customer" || body.kind === "supplier")) r.record.balance = num((await balancesFor([r.record.id])).get(r.record.id));
  return r;
});
