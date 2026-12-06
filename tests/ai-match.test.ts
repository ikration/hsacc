import { describe, it, expect } from "vitest";
import { fuzzyScore, translit, sound, looseSimilarity } from "@/lib/ai/match";

describe("approximate names", () => {
  it("reads Hindi script and spelling variants alike", () => {
    expect(translit("सादा मेड")).toBe("sada med");
    expect(translit("कमांडर बैग")).toBe("kamandar baig");
    expect(sound("Saada")).toBe(sound("sada"));
    expect(sound("Phenyl")).toBe(sound("fenyl"));
  });

  it("finds a name from short forms, word order, spacing, typos and Hindi script", () => {
    const name = "Filter Sada Medium";
    for (const said of ["filter sada med", "sada med", "saada medium", "medium sada", "filtr sada medium", "sadamed", "filter sada med wala", "फ़िल्टर सादा मीडियम"]) expect(fuzzyScore(name, said), said).toBeGreaterThanOrEqual(50);
    expect(fuzzyScore(name, "Filter Sada Medium")).toBe(100);
  });

  it("does not match unrelated names", () => {
    for (const said of ["rahul", "commander bag", "zubair", "chai"]) expect(fuzzyScore("Filter Sada Medium", said), said).toBe(0);
    expect(looseSimilarity("Filter Sada Medium", "Commander Bag")).toBeLessThan(0.4);
    expect(looseSimilarity("Filter Sada Medium", "fltr sda mdm")).toBeGreaterThanOrEqual(0.4);
  });
});
