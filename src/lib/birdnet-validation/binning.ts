/**
 * Bin allocation for score-stratified validation sampling.
 *
 * Pure — no database, no I/O. Given how many detections exist in each
 * confidence bin and how many clips we want in total, decide how many to draw
 * from each bin.
 *
 * WHY UNIFORM RATHER THAN PROPORTIONAL: BirdNET score distributions are
 * strongly U-shaped. Ramphastos ambiguus has 28,069 detections in [0.1, 0.2)
 * and 50,435 in [0.9, 1.0), but only ~11,000 in each middle bin. A sample drawn
 * proportionally mirrors that shape and starves the transition zone — exactly
 * the region where the threshold sits and where the logistic fit needs
 * resolution. Drawing equal numbers per bin is what makes the threshold
 * estimate stable (Panwar, in prep.; Symes, pers. comm. 2026).
 */

/**
 * Distribute `target` draws across bins, capped by each bin's availability.
 *
 * Starts from an even split, then hands any shortfall (from bins with fewer
 * detections than their share) to the bins that still have headroom, one draw
 * at a time in round-robin order.
 *
 * The round-robin spread is deliberate. Handing the shortfall out in proportion
 * to remaining availability would concentrate the extra draws in the already-
 * dense extreme bins, drifting the design back toward the proportional sample
 * this whole approach exists to avoid. Round-robin keeps the realised
 * allocation as close to uniform as each bin's availability permits.
 *
 * Returns an array parallel to `available`. Sums to `target`, or to
 * `sum(available)` when the species has fewer detections than requested.
 */
export function allocateBins(available: number[], target: number): number[] {
  const n = available.length;
  const alloc = new Array<number>(n).fill(0);
  if (n === 0 || target <= 0) return alloc;

  const base = Math.floor(target / n);
  for (let i = 0; i < n; i++) {
    alloc[i] = Math.min(Math.max(0, available[i]), base);
  }

  let remaining = target - alloc.reduce((sum, v) => sum + v, 0);

  while (remaining > 0) {
    let handedOut = 0;
    for (let i = 0; i < n && remaining > 0; i++) {
      if (alloc[i] < available[i]) {
        alloc[i]++;
        remaining--;
        handedOut++;
      }
    }
    // No bin had headroom: total availability is below the target. The caller
    // gets everything that exists, which is the honest outcome for a species
    // with few detections.
    if (handedOut === 0) break;
  }

  return alloc;
}

/** Per-bin allocation report, for surfacing the realised design in the UI. */
export interface BinAllocation {
  binIndex: number;
  lo: number;
  hi: number;
  available: number;
  allocated: number;
}

/** Pair bin edges with availability and allocation for display. */
export function describeAllocation(
  edges: Array<{ lo: number; hi: number }>,
  available: number[],
  allocated: number[]
): BinAllocation[] {
  return edges.map((edge, i) => ({
    binIndex: i,
    lo: edge.lo,
    hi: edge.hi,
    available: available[i] ?? 0,
    allocated: allocated[i] ?? 0,
  }));
}

/** Most clips one "Añadir clips" request may draw. A paste-sanity ceiling, not
 *  a design number: each request is one stratified draw (~2 s), and a reviewer
 *  needs days for even 100. */
export const MAX_ADDITIONAL_DRAW = 1000;

/**
 * Per-bin targets for topping up a sample that already exists.
 *
 * `remaining` is what is still drawable in each bin — detections not already
 * in the sample. With `binIndex` null the extra clips spread across bins the
 * same way the original draw did (`allocateBins`: even, round-robin shortfall).
 * With a bin chosen, every extra clip comes from that bin, capped by what is
 * left in it — "or however many are left" for a sparse species.
 *
 * Restricting to one bin is a manual choice, never inferred from the outcomes:
 * the collaborator asked for it as a dial to turn while the effect on the fit
 * is still being worked out (drawing on the score, not the outcome, keeps the
 * logistic fit unbiased, but the bin table stops being uniform).
 */
export function planAdditionalDraw(
  remaining: number[],
  count: number,
  binIndex: number | null
): number[] {
  if (binIndex === null) return allocateBins(remaining, count);
  const alloc = new Array<number>(remaining.length).fill(0);
  if (binIndex < 0 || binIndex >= remaining.length || count <= 0) return alloc;
  alloc[binIndex] = Math.min(count, Math.max(0, remaining[binIndex]));
  return alloc;
}
