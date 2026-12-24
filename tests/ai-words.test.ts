import { describe, it, expect } from "vitest";
import { normalise, takePeriod } from "@/lib/ai/words";

// Dates and spellings read from a question without AI. Today is Thursday 24 December 2026.
const T = "2026-12-24";
const read = (q: string, today = T, names: string[] = []) => takePeriod(normalise(q), today, names);
const D = (from: string, to = from) => ({ from, to });

describe("dates in a question", () => {
  it.each([
    ["aaj ki sale", [{ period: "today" }], "sale"],
    ["kal ki sale", [{ period: "yesterday" }], "sale"],
    ["parso ki sale", [D("2026-12-22")], "sale"],
    ["sale of 15 december", [D("2026-12-15")], "sale"],
    ["15th dec sale", [D("2026-12-15")], "sale"],
    ["december 15 ki sale", [D("2026-12-15")], "sale"],
    ["15 tarikh ki sale", [D("2026-12-15")], "sale"],
    ["28 tarikh ki sale", [D("2026-11-28")], "sale"], // not come yet this month: last month's
    ["30 december ki sale", [D("2025-12-30")], "sale"], // not come yet this year: last year's
    ["15 december 2025 ki sale", [D("2025-12-15")], "sale"],
    ["1 se 10 december ki sale", [D("2026-12-01", "2026-12-10")], "sale"],
    ["1 to 10 dec sales", [D("2026-12-01", "2026-12-10")], "sales"],
    ["1 november se 15 december tak ki sale", [D("2026-11-01", "2026-12-15")], "sale"],
    ["1 december se ab tak ki sale", [D("2026-12-01", "2026-12-24")], "sale"],
    ["pichhle 30 din ki sale", [D("2026-11-25", "2026-12-24")], "sale"],
    ["last week sales", [D("2026-12-14", "2026-12-20")], "sales"],
    ["is hafte ki sale", [{ period: "this_week" }], "sale"],
    ["pichle mahine ka kharcha", [{ period: "last_month" }], "kharcha"],
    ["november ka kharcha", [D("2026-11-01", "2026-11-30")], "kharcha"],
    ["december ka kharcha", [D("2026-12-01", "2026-12-24")], "kharcha"],
    ["is saal ki sale", [D("2026-04-01", "2026-12-24")], "sale"], // the financial year
    ["pichhle saal ki sale", [D("2025-04-01", "2026-03-31")], "sale"],
    ["aaj aur kal ki sale", [{ period: "today" }, { period: "yesterday" }], "aur sale"],
    ["aaj tak ki sale", [D("2025-11-19", "2026-12-24")], "sale"],
    ["पिछले महीने की बिक्री", [{ period: "last_month" }], "sale"],
    ["15/12/2026 ki sale", [D("2026-12-15")], "sale"],
    ["month wise sale", [], "month wise sale"],
    ["cash kitna hai", [], "cash kitna hai"],
  ])("%s", (q, periods, rest) => {
    expect(read(q)).toEqual({ rest, periods });
  });
  it("the financial year turns on 1 April", () => {
    expect(read("is saal ki sale", "2027-02-10").periods).toEqual([D("2026-04-01", "2027-02-10")]);
    expect(read("pichhle saal ki sale", "2027-04-02").periods).toEqual([D("2026-04-01", "2027-03-31")]);
  });
  it("a date that doesn't exist is not turned into another one", () => {
    expect(read("31 november ki sale").periods).not.toContainEqual(D("2026-12-01"));
    expect(read("31/02/2026 ki sale").periods).toEqual([]);
  });
  it("a name that holds a month stays a name", () => {
    expect(read("jan mohammad ka balance", T, ["jan mohammad"])).toEqual({ rest: "jan mohammad ka balance", periods: [] });
  });
});

describe("spellings", () => {
  it("common misspellings and Hindi script become the words the queries know", () => {
    expect(normalise("Aj ki SEL ktni hui?")).toBe("aaj ki sale kitni hui");
    expect(normalise("राहुल का उधार कितना है")).toBe("rahul ka udhaar kitna hai");
    expect(normalise("udhari baki")).toBe("udhaar baaki");
  });
});
