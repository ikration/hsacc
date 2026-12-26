import { payLimits, payRecords, payWords, PAY_RATINGS } from "@/lib/pay-record";
import { num, preflight, withUser } from "@/lib/mobile-api";

export const OPTIONS = preflight;

/** Payment record of every party who bought on credit in the last 12 months, best payers first. */
export const GET = withUser(async () => {
  const [rows, limits] = await Promise.all([payRecords(), payLimits()]);
  return {
    limits,
    rows: rows.map((r) => ({
      party: { id: r.partyId, name: r.name, phone: r.phone, town: null, balance: num(r.owes) },
      rating: r.rating, label: PAY_RATINGS[r.rating], text: payWords(r),
      credit: num(r.credit), overdue: num(r.overdue), overdueDays: r.overdueDays, owes: num(r.owes), lastPaid: r.lastPaid,
    })),
  };
});
