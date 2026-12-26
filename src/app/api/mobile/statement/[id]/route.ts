import { partyBalances, partyStatement, LEDGER_KINDS, type LedgerKind } from "@/lib/ledger";
import { payRecords, payWords, PAY_RATINGS } from "@/lib/pay-record";
import { isDateStr } from "@/lib/dates";
import { ApiError, num, preflight, withUser } from "@/lib/mobile-api";

export const OPTIONS = preflight;

/**
 * A party's combined statement for the app, from the portal's own partyStatement.
 * "out" = debit (goods sold / money paid went OUT of the shop), "in" = credit (money received /
 * goods bought came IN). Balance: + they owe us (to receive), - we owe them (to pay).
 * receive / pay are the party's To receive and To pay now, kept apart (a party can be both).
 * Optional filters: ?kind=SALE|PURCHASE|RECEIPT|PAYMENT&from=YYYY-MM-DD&to=YYYY-MM-DD
 */
export const GET = withUser(async (req, _user, ctx: { params: Promise<{ id: string }> }) => {
  const id = parseInt((await ctx.params).id, 10) || 0;
  const u = new URL(req.url).searchParams;
  const kind = (u.get("kind") ?? "") in LEDGER_KINDS ? (u.get("kind") as LedgerKind) : "";
  const from = isDateStr(u.get("from")) ? u.get("from")! : undefined;
  const to = isDateStr(u.get("to")) ? u.get("to")! : undefined;
  const [s, bal, [rec]] = await Promise.all([partyStatement(id, undefined, { kind, from, to }).catch(() => null), partyBalances(undefined, { ids: [id] }), payRecords({ partyId: id })]);
  if (!s || !bal[0]) throw new ApiError(404, "That party was not found.");
  const b = bal[0];
  const p = s.party;
  return {
    party: { id: p.id, name: p.name, type: p.type, phone: p.phone, whatsapp: p.whatsapp, town: p.town, contactPerson: p.contactPerson, address: p.address, mergedIntoId: p.mergedIntoId },
    opening: num(s.opening),
    broughtForward: num(s.broughtForward),
    closing: num(s.closing),
    endBalance: num(s.endBalance),
    receive: num(b.receive),
    pay: num(b.pay),
    totals: { sales: num(b.totals.sales), purchases: num(b.totals.purchases), received: num(b.totals.receipts.plus(b.totals.paidAtSale)), paid: num(b.totals.payments.plus(b.totals.paidAtPurchase)) },
    /** how they pay for what they buy on credit (null: nothing bought on credit in the last 12 months) */
    record: rec ? { rating: rec.rating, label: PAY_RATINGS[rec.rating], text: payWords(rec), overdue: num(rec.overdue), overdueDays: rec.overdueDays } : null,
    totalIn: num(s.totalCredit),
    totalOut: num(s.totalDebit),
    filtered: s.filtered,
    from: from ?? null,
    to: to ?? null,
    // newest first, the way a phone list reads
    rows: s.rows
      .map((r) => ({ date: r.date, ref: r.ref, kind: r.kind, text: r.text, in: num(r.in), out: num(r.out), balance: num(r.balance), cancelled: r.cancelled, against: r.against }))
      .reverse(),
  };
});
