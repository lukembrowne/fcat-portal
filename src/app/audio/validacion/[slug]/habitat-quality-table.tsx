"use client";

import { useMemo, useState } from "react";

import { SortIcon } from "@/components/sort-icon";
import { getHabitatName } from "@/app/biochoco/overview/types";
import {
  falsePositiveRate,
  type HabitatQuality,
} from "@/lib/birdnet-validation/habitat-quality";

export type HabitatSortKey = "habitat" | "drawn" | "judged" | "rawRate" | "judgedAbove" | "aboveRate";
type SortDir = "asc" | "desc";

/**
 * Above-threshold rates are flagged past this: the fitted threshold targets
 * 95% precision, so a habitat above 5% false positives among the KEPT clips is
 * carrying more than its share. Only with enough clips for it to mean anything.
 */
const FLAG_RATE = 0.05;
const FLAG_MIN_N = 5;

export function habitatLabel(habitat: string | null): string {
  return habitat === null ? "Sin hábitat" : getHabitatName(habitat);
}

function sortValue(row: HabitatQuality, key: HabitatSortKey): number | null {
  switch (key) {
    case "drawn":
      return row.drawn;
    case "judged":
      return row.judged;
    case "judgedAbove":
      return row.judgedAbove;
    case "rawRate":
      return falsePositiveRate(row.incorrect, row.judged);
    case "aboveRate":
      return falsePositiveRate(row.incorrectAbove, row.judgedAbove);
    default:
      return null;
  }
}

/**
 * Pure sort. Habitat label is the stable tiebreak; the unknown habitat sorts
 * last on name in both directions, and a missing value (withheld or nothing
 * judged) sorts below every real one.
 */
export function sortHabitatQuality(
  rows: HabitatQuality[],
  key: HabitatSortKey,
  dir: SortDir
): HabitatQuality[] {
  const sign = dir === "asc" ? 1 : -1;
  const byName = (a: HabitatQuality, b: HabitatQuality) => {
    if (a.habitat === b.habitat) return 0;
    if (a.habitat === null) return 1;
    if (b.habitat === null) return -1;
    return habitatLabel(a.habitat).localeCompare(habitatLabel(b.habitat));
  };
  return [...rows].sort((a, b) => {
    if (key === "habitat") {
      if (a.habitat === null || b.habitat === null) return byName(a, b);
      return byName(a, b) * sign;
    }
    const cmp = (sortValue(a, key) ?? -1) - (sortValue(b, key) ?? -1);
    return cmp !== 0 ? cmp * sign : byName(a, b);
  });
}

function RateCell({
  incorrect,
  judged,
  flag,
}: {
  incorrect: number | null;
  judged: number | null;
  flag: boolean;
}) {
  const rate = falsePositiveRate(incorrect, judged);
  if (rate === null) {
    return <td className="whitespace-nowrap py-1 pl-3 text-right tabular-nums text-muted-foreground">—</td>;
  }
  const flagged = flag && judged! >= FLAG_MIN_N && rate > FLAG_RATE;
  return (
    <td
      className={`whitespace-nowrap py-1 pl-3 text-right tabular-nums ${
        flagged ? "font-medium text-amber-800" : ""
      }`}
      title={flagged ? "Más del 5 % de falsos positivos sobre el umbral" : undefined}
    >
      {Math.round(rate * 100)} %{" "}
      <span className="text-xs text-muted-foreground">
        ({incorrect}/{judged})
      </span>
    </td>
  );
}

export function HabitatQualityTable({
  habitats,
  hasThreshold,
}: {
  habitats: HabitatQuality[];
  hasThreshold: boolean;
}) {
  const [sortKey, setSortKey] = useState<HabitatSortKey>("drawn");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  const sorted = useMemo(
    () => sortHabitatQuality(habitats, sortKey, sortDir),
    [habitats, sortKey, sortDir]
  );

  const toggle = (key: HabitatSortKey) => {
    if (key === sortKey) {
      setSortDir(sortDir === "asc" ? "desc" : "asc");
    } else {
      setSortKey(key);
      setSortDir(key === "habitat" ? "asc" : "desc");
    }
  };

  const header = (key: HabitatSortKey, label: string, right = true) => (
    <th className={`whitespace-nowrap py-1 ${right ? "pl-3 text-right" : ""}`}>
      <button
        type="button"
        onClick={() => toggle(key)}
        className={`inline-flex items-center gap-1 hover:text-foreground ${
          right ? "flex-row-reverse" : ""
        }`}
      >
        {label}
        <SortIcon direction={sortKey === key ? sortDir : false} />
      </button>
    </th>
  );

  return (
    <table className="w-full text-sm">
      <thead className="sticky top-0 bg-card">
        <tr className="border-b text-left text-xs text-muted-foreground">
          {header("habitat", "Hábitat", false)}
          {header("drawn", "Muestreadas")}
          {header("judged", "Revisadas")}
          {header("rawRate", "% incorrectas")}
          {hasThreshold ? header("judgedAbove", "Revisadas ≥ umbral") : null}
          {hasThreshold ? header("aboveRate", "% incorrectas ≥ umbral") : null}
        </tr>
      </thead>
      <tbody>
        {sorted.map((h) => (
          <tr key={h.habitat ?? "__sin_habitat__"} className="border-b last:border-0">
            <td className="whitespace-nowrap py-1">
              {h.habitat === null ? (
                <span className="italic text-muted-foreground">Sin hábitat</span>
              ) : (
                habitatLabel(h.habitat)
              )}
            </td>
            <td className="whitespace-nowrap py-1 pl-3 text-right tabular-nums">{h.drawn}</td>
            <td className="whitespace-nowrap py-1 pl-3 text-right tabular-nums">{h.judged ?? "—"}</td>
            <RateCell incorrect={h.incorrect} judged={h.judged} flag={false} />
            {hasThreshold ? (
              <td className="whitespace-nowrap py-1 pl-3 text-right tabular-nums">{h.judgedAbove ?? "—"}</td>
            ) : null}
            {hasThreshold ? (
              <RateCell incorrect={h.incorrectAbove} judged={h.judgedAbove} flag />
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
