import { describe, expect, it } from "vitest";

import { filterMyAnswers, sortMyAnswers, type MyAnswerRow } from "../my-answers-table";

const row = (over: Partial<MyAnswerRow>): MyAnswerRow => ({
  sampleId: 1,
  outcome: "correct",
  correctedSpecies: null,
  note: null,
  siteName: "Sitio A",
  recordedAt: "2025-01-01 05:00",
  reviewedAt: "2026-11-01T10:00:00.000Z",
  ...over,
});

describe("sortMyAnswers", () => {
  it("sorts by answer time, newest first", () => {
    const rows = [
      row({ sampleId: 1, reviewedAt: "2026-11-01T10:00:00.000Z" }),
      row({ sampleId: 2, reviewedAt: "2026-11-03T10:00:00.000Z" }),
      row({ sampleId: 3, reviewedAt: "2026-11-02T10:00:00.000Z" }),
    ];
    expect(sortMyAnswers(rows, "reviewedAt", "desc").map((r) => r.sampleId)).toEqual([2, 3, 1]);
  });

  it("puts missing values last in both directions and breaks ties on sample id", () => {
    const rows = [
      row({ sampleId: 3, note: null }),
      row({ sampleId: 2, note: "canto" }),
      row({ sampleId: 1, note: "canto" }),
    ];
    expect(sortMyAnswers(rows, "note", "asc").map((r) => r.sampleId)).toEqual([1, 2, 3]);
    expect(sortMyAnswers(rows, "note", "desc").map((r) => r.sampleId)).toEqual([1, 2, 3]);
  });
});

describe("filterMyAnswers", () => {
  it("matches note, site and corrected species, ignoring accents and case", () => {
    const rows = [
      row({ sampleId: 1, note: "Llamada de alarma" }),
      row({ sampleId: 2, siteName: "Río Canandé" }),
      row({ sampleId: 3, correctedSpecies: "Ortalis erythroptera" }),
    ];
    expect(filterMyAnswers(rows, "ALARMA").map((r) => r.sampleId)).toEqual([1]);
    expect(filterMyAnswers(rows, "rio canande").map((r) => r.sampleId)).toEqual([2]);
    expect(filterMyAnswers(rows, "ortalis").map((r) => r.sampleId)).toEqual([3]);
    expect(filterMyAnswers(rows, "  ")).toHaveLength(3);
  });
});
