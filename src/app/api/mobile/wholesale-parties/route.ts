import { MAX_DAYS } from "@/lib/daily-sales";
import { addDays, isDateStr, monthStart, todayStr } from "@/lib/dates";
import { num, preflight, withUser } from "@/lib/mobile-api";
import { wholesaleByParty } from "@/lib/wholesale-pay";

export const OPTIONS = preflight;

/**
 * Who bought wholesale in cash, in bank / UPI and on credit: ?from=YYYY-MM-DD&to=YYYY-MM-DD (default:
 * this month to today). Every party with its bills, so the app's Date-wise sales can open each figure.
 */
export const GET = withUser(async (req) => {
  const sp = new URL(req.url).searchParams;
  let to = isDateStr(sp.get("to")) ? sp.get("to")! : todayStr();
  let from = isDateStr(sp.get("from")) ? sp.get("from")! : monthStart(to);
  if (from > to) [from, to] = [to, from];
  if (addDays(from, MAX_DAYS) < to) from = addDays(to, -MAX_DAYS);
  const parties = await wholesaleByParty(from, to);
  return {
    from,
    to,
    parties: parties.map((p) => ({
      id: p.id,
      name: p.name,
      cash: num(p.cash),
      bank: num(p.bank),
      credit: num(p.credit),
      bills: p.bills.map((b) => ({ id: b.id, number: b.number, date: b.date, isReturn: b.isReturn, billed: num(b.billed), cash: num(b.cash), bank: num(b.bank), credit: num(b.credit) })),
    })),
  };
});
