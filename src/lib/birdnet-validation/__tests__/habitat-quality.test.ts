import { describe, expect, it } from "vitest";

import {
  falsePositiveRate,
  summarizeHabitatQuality,
  type HabitatOutcome,
} from "../habitat-quality";

const samples = [
  { sampleId: 1, habitat: "pasture", confidence: 0.2 },
  { sampleId: 2, habitat: "pasture", confidence: 0.9 },
  { sampleId: 3, habitat: "pasture", confidence: 0.95 },
  { sampleId: 4, habitat: "primary_forest", confidence: 0.85 },
  { sampleId: 5, habitat: null, confidence: 0.5 },
  { sampleId: 6, habitat: "pasture", confidence: 0.4 },
];
const outcomes = new Map<number, HabitatOutcome>([
  [1, "incorrect"],
  [2, "incorrect"],
  [3, "correct"],
  [4, "correct"],
  [5, "uncertain"],
  // 6 unreviewed
]);

describe("summarizeHabitatQuality", () => {
  it("counts raw and above-threshold false positives per habitat", () => {
    const rows = summarizeHabitatQuality(samples, outcomes, 0.85, true);
    const pasture = rows.find((r) => r.habitat === "pasture")!;
    expect(pasture).toEqual({
      habitat: "pasture",
      drawn: 4,
      judged: 3,
      incorrect: 2,
      judgedAbove: 2,
      incorrectAbove: 1,
    });
    // threshold is inclusive
    expect(rows.find((r) => r.habitat === "primary_forest")!.judgedAbove).toBe(1);
  });

  it("excludes uncertain answers and keeps the unknown habitat as the last row", () => {
    const rows = summarizeHabitatQuality(samples, outcomes, 0.85, true);
    const last = rows[rows.length - 1];
    expect(last.habitat).toBeNull();
    expect(last.drawn).toBe(1);
    expect(last.judged).toBe(0);
  });

  it("nulls above-threshold counts when there is no threshold", () => {
    const rows = summarizeHabitatQuality(samples, outcomes, null, true);
    expect(rows.every((r) => r.judgedAbove === null && r.incorrectAbove === null)).toBe(true);
    expect(rows.find((r) => r.habitat === "pasture")!.incorrect).toBe(2);
  });

  it("withholds every outcome count when not released, keeping drawn", () => {
    const rows = summarizeHabitatQuality(samples, outcomes, 0.85, false);
    for (const r of rows) {
      expect(r.judged).toBeNull();
      expect(r.incorrect).toBeNull();
      expect(r.judgedAbove).toBeNull();
      expect(r.incorrectAbove).toBeNull();
      expect(r.drawn).toBeGreaterThan(0);
    }
  });
});

describe("falsePositiveRate", () => {
  it("divides, and is null with nothing judged", () => {
    expect(falsePositiveRate(1, 4)).toBe(0.25);
    expect(falsePositiveRate(0, 0)).toBeNull();
    expect(falsePositiveRate(null, 3)).toBeNull();
  });
});
