/**
 * Per-habitat false-positive summary for one species' validation sample.
 *
 * The question it answers: are this species' false positives concentrated in
 * one or a few habitats? Two rates per habitat:
 *
 * - **raw**: incorrect / (correct + incorrect) over every reviewed clip. The
 *   sample is stratified by score band, NOT proportional to how detections
 *   occur, so a habitat whose clips sit mostly in low bands looks worse here
 *   even if BirdNET behaves identically there. Shown, but read with that.
 * - **above threshold**: the same rate over clips with confidence >= the
 *   fitted 95% threshold — the detections that would actually be kept.
 *
 * Uncertain answers are excluded from both denominators, as the fit drops
 * them. Pure: the caller resolves habitat, the outcome set (fit-eligible
 * reviews only — never pooled across reviewers) and blinding.
 */

export type HabitatOutcome = "correct" | "incorrect" | "uncertain";

export interface HabitatSampleInput {
  sampleId: number;
  /** Habitat key (e.g. `cacao_giz`), or null when it could not be resolved. */
  habitat: string | null;
  /** Snapshot confidence shown to the reviewer. */
  confidence: number;
}

export interface HabitatQuality {
  /** Null = habitat unknown; rendered as its own row, never dropped. */
  habitat: string | null;
  drawn: number;
  /** Fit-eligible answers that were correct or incorrect (uncertain excluded). */
  judged: number | null;
  incorrect: number | null;
  /** Clips at or above the fitted threshold with a correct/incorrect answer. */
  judgedAbove: number | null;
  incorrectAbove: number | null;
}

/**
 * @param release false when the outcome counts must be withheld (no
 *   fit-eligible set, or the caller is still blind); only `drawn` survives.
 * @param threshold the fitted 95% threshold, or null when there is none — the
 *   above-threshold counts are then null.
 */
export function summarizeHabitatQuality(
  samples: HabitatSampleInput[],
  outcomeBySample: Map<number, HabitatOutcome>,
  threshold: number | null,
  release: boolean
): HabitatQuality[] {
  const byHabitat = new Map<
    string | null,
    { drawn: number; judged: number; incorrect: number; judgedAbove: number; incorrectAbove: number }
  >();
  for (const s of samples) {
    const e = byHabitat.get(s.habitat) ?? {
      drawn: 0,
      judged: 0,
      incorrect: 0,
      judgedAbove: 0,
      incorrectAbove: 0,
    };
    e.drawn += 1;
    const outcome = outcomeBySample.get(s.sampleId);
    if (outcome === "correct" || outcome === "incorrect") {
      const wrong = outcome === "incorrect" ? 1 : 0;
      e.judged += 1;
      e.incorrect += wrong;
      if (threshold != null && s.confidence >= threshold) {
        e.judgedAbove += 1;
        e.incorrectAbove += wrong;
      }
    }
    byHabitat.set(s.habitat, e);
  }

  return [...byHabitat.entries()]
    .map(([habitat, c]) => ({
      habitat,
      drawn: c.drawn,
      judged: release ? c.judged : null,
      incorrect: release ? c.incorrect : null,
      judgedAbove: release && threshold != null ? c.judgedAbove : null,
      incorrectAbove: release && threshold != null ? c.incorrectAbove : null,
    }))
    .sort((a, b) => {
      if (a.habitat === null) return 1;
      if (b.habitat === null) return -1;
      return b.drawn - a.drawn || a.habitat.localeCompare(b.habitat);
    });
}

/** Rate as a fraction, or null when there is nothing to divide by. */
export function falsePositiveRate(incorrect: number | null, judged: number | null): number | null {
  if (incorrect == null || judged == null || judged === 0) return null;
  return incorrect / judged;
}
