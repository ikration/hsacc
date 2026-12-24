import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { formatPhone, joinPhone, parsePhone, phoneError, phoneMatches, samePhone, showNum, typedPhone, waNumber } from "@/lib/phone";

describe("mobile numbers", () => {
  it("are saved as +91 98260-12345 however they are typed", () => {
    for (const s of ["9826012345", "98260 12345", "98260-12345", "+91 9826012345", "+919826012345", "+91-98260-12345", "919826012345", "09826012345", "+91 098260 12345"]) expect(formatPhone(s)).toBe("+91 98260-12345");
    expect(formatPhone("")).toBeNull();
    expect(formatPhone(null)).toBeNull();
    // incomplete or other countries: nothing is lost
    expect(formatPhone("98260")).toBe("98260");
    expect(formatPhone("+971 50 123 4567")).toBe("+971 501234567");
    expect(formatPhone("+971501234567")).toBe("+971 501234567");
  });
  it("typing keeps the 00000-00000 pattern and at most 10 digits", () => {
    let num = "";
    for (const c of "98260123456") num = typedPhone("91", showNum("91", num) + c).num;
    expect(showNum("91", num)).toBe("98260-12345");
    expect(showNum("91", "98260")).toBe("98260");
    // half-typed values survive being saved in the form and read back
    for (let i = 1; i <= 10; i++) expect(parsePhone(joinPhone("91", "9198260123".slice(0, i)))).toEqual({ code: "91", num: "9198260123".slice(0, i) });
    expect(typedPhone("91", "+91 98260 12345")).toEqual({ code: "91", num: "9826012345" });
    expect(typedPhone("91", "098260 12345")).toEqual({ code: "91", num: "9826012345" });
    expect(joinPhone("91", "")).toBe("");
  });
  it("checks the length, and gives WhatsApp the number with its country code", () => {
    expect(phoneError("")).toBe("");
    expect(phoneError("+91 98260-1234")).toMatch(/10 digits; 9 typed/);
    expect(waNumber("98260 12345")).toBe("919826012345");
    expect(waNumber("+971 501234567")).toBe("971501234567");
    expect(waNumber("98260")).toBeNull();
    expect(samePhone("98260 12345", "+91 98260-12345")).toBe(true);
  });
  it("are found by any way of typing them", () => {
    expect(phoneMatches("+91 98260-12345", "9826012345")).toBe(true);
    expect(phoneMatches("98260 12345", "60123")).toBe(true);
    expect(phoneMatches("+91 98260-12345", "Royal")).toBe(false);
    expect(phoneMatches(null, "98260")).toBe(false);
  });
  it("the app uses the same code", () => {
    expect(readFileSync("mobile/src/phone.ts", "utf8")).toBe(readFileSync("src/lib/phone.ts", "utf8"));
  });
});
