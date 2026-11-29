import { partyStatement } from "@/lib/ledger";
import { ApiError, num, preflight, withUser } from "@/lib/mobile-api";

export const OPTIONS = preflight;

/**
 * A customer's or supplier's statement for the app, from the portal's own partyStatement.
 * "in" and "out" are from the shop's side: money received / goods bought came IN; goods sold /
 * money paid went OUT. Balance: + they owe us (to receive), - we owe them (to pay).
 */
export const GET = withUser(async (_req, _user, ctx: { params: Promise<{ id: string }> }) => {
  const id = parseInt((await ctx.params).id, 10) || 0;
  const s = await partyStatement(id).catch(() => null);
  if (!s) throw new ApiError(404, "That customer or supplier was not found.");
  const live = s.rows.filter((r) => !r.cancelled);
  return {
    party: { id: s.party.id, name: s.party.name, type: s.party.type, phone: s.party.phone, town: s.party.town },
    opening: num(s.opening),
    closing: num(s.closing),
    totalIn: num(live.reduce((a, r) => a.plus(r.in), s.opening.mul(0))),
    totalOut: num(live.reduce((a, r) => a.plus(r.out), s.opening.mul(0))),
    // newest first, the way a phone list reads
    rows: s.rows
      .map((r) => ({ date: r.date, ref: r.ref, text: r.text, in: num(r.in), out: num(r.out), balance: num(r.balance), cancelled: r.cancelled }))
      .reverse(),
  };
});
