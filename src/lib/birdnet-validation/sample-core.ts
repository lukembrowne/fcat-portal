/**
 * The stratified draw, without permission or routing concerns.
 *
 * Lives outside `actions.ts` so three callers can share it: creating one
 * species, creating many through the bulk importer, and re-running a draw that
 * failed the first time. The bulk path runs it once per created species inside
 * ONE server action, which matters twice over:
 *
 *  - `loadSiteHabitatMap` is wrapped in `React.cache`, so every iteration
 *    inside that single request shares one ODK round-trip. Looping over a
 *    server action instead would pay the ODK cost per species.
 *  - This throws instead of returning a result, so the bulk caller can catch
 *    per species and keep going. One species failing — ODK down, no accessible
 *    detections — must not roll back the other four.
 *
 * Cost, measured end to end against the dev database: 1.4-2.0 s per species,
 * and nearly flat in how common the species is. The floor is ~170 ms per score
 * bin — nine windowed queries each paying the species-index scan on a 2.5M-row
 * table — so a species with 93 detections costs about what one with 25,000
 * does. That flatness is why the importer's chunk size is the only lever
 * available; there is no cheap species to batch more of.
 */

import "server-only";

import { eq, sql } from "drizzle-orm";

import { db } from "@/db";
import { birdnetValidationCampaigns, birdnetValidationSamples } from "@/db/schema";
import { loadSiteHabitatMap } from "@/lib/habitat-lookup";
import { log } from "@/lib/log";
import { MAX_ADDITIONAL_DRAW, planAdditionalDraw } from "./binning";
import {
  countByBin,
  drawAllocated,
  drawStratifiedSample,
  presentationOrder,
  type SampleCandidate,
} from "./sampling";
import { isPastReview } from "./types";

/**
 * Attach the ODK habitat snapshot to drawn candidates.
 *
 * Habitat is reporting metadata, never a sampling quota — ODK can be down, and
 * a failed lookup must not block a draw. Degrades to nulls with a warning.
 */
export async function attachHabitat(
  candidates: SampleCandidate[]
): Promise<Array<SampleCandidate & { habitat: string | null }>> {
  let habitatMap = new Map<string, string>();
  try {
    habitatMap = await loadSiteHabitatMap();
  } catch (err) {
    log.warn({ err }, "[birdnet-validation] habitat lookup failed; sampling without it");
  }
  return candidates.map((c) => ({
    ...c,
    habitat: c.siteName ? (habitatMap.get(c.siteName) ?? null) : null,
  }));
}

export interface DrawResult {
  inserted: number;
  /** Per-bin availability, for reporting the realised design. */
  available: number[];
  /** Per-bin target from allocateBins. */
  allocated: number[];
}

/**
 * Draw and insert a species' stratified sample.
 *
 * The draw runs BEFORE the transaction: better-sqlite3 transactions are
 * synchronous and cannot await, and the habitat lookup is an ODK round-trip.
 *
 * Throws with a Spanish message on failure; `errorResult` surfaces
 * `error.message` verbatim, so callers return the same strings they always did.
 */
export async function drawSampleCore(
  campaign: typeof birdnetValidationCampaigns.$inferSelect,
  ctProjects: number[] | "all"
): Promise<DrawResult> {
  if (campaign.status === "abandoned") {
    throw new Error("Esta validación fue descartada");
  }
  if (campaign.sampledAt) {
    throw new Error("La muestra ya fue extraída");
  }

  // Normally empty — a campaign either has its sample or has nothing. Kept
  // because the unique index on (campaign_id, audio_identification_id) turns a
  // re-draw over existing rows into a constraint error rather than a message.
  const priorRows = await db
    .select({ identId: birdnetValidationSamples.audioIdentificationId })
    .from(birdnetValidationSamples)
    .where(eq(birdnetValidationSamples.campaignId, campaign.id));
  const excludeIds = priorRows.map((r) => r.identId);

  const { candidates, available, allocated } = await drawStratifiedSample({
    species: campaign.species,
    ctProjects,
    binCount: campaign.binCount,
    target: campaign.targetSampleSize,
    seed: campaign.seed,
    excludeIds,
  });

  if (candidates.length === 0) {
    throw new Error("No hay detecciones de esta especie en los proyectos accesibles");
  }

  const withHabitat = await attachHabitat(candidates);
  // `drawStratifiedSample` emits bin by bin ascending. Using that as queue
  // order would walk the reviewer from the worst clips to the best — see
  // `presentationOrder`.
  const ordered = presentationOrder(withHabitat, campaign.seed);
  const offset = excludeIds.length;

  db.transaction((tx) => {
    ordered.forEach((c, i) => {
      tx.insert(birdnetValidationSamples)
        .values({
          campaignId: campaign.id,
          audioIdentificationId: c.audioIdentificationId,
          confidence: c.confidence,
          binIndex: c.binIndex,
          deploymentId: c.deploymentId,
          siteName: c.siteName,
          habitat: c.habitat,
          orderIndex: offset + i,
        })
        .run();
    });
    tx.update(birdnetValidationCampaigns)
      .set({ status: "sampled", sampledAt: new Date() })
      .where(eq(birdnetValidationCampaigns.id, campaign.id))
      .run();
  });

  return { inserted: ordered.length, available, allocated };
}

// ---------------------------------------------------------------------------
// Topping up an existing sample
// ---------------------------------------------------------------------------

async function existingSample(campaignId: number) {
  const rows = await db
    .select({
      identId: birdnetValidationSamples.audioIdentificationId,
      binIndex: birdnetValidationSamples.binIndex,
    })
    .from(birdnetValidationSamples)
    .where(eq(birdnetValidationSamples.campaignId, campaignId));
  return rows;
}

export interface TopUpOptions {
  binCount: number;
  /** Clips already in the sample, per bin. */
  drawn: number[];
  /** Detections NOT yet in the sample, per bin, in the caller's scope. */
  remaining: number[];
}

/**
 * What a top-up could draw, per bin. Costs one GROUP BY over the species
 * (~0.2-2 s), so it is fetched when the form opens, not on every page render.
 */
export async function topUpOptionsCore(
  campaign: typeof birdnetValidationCampaigns.$inferSelect,
  ctProjects: number[] | "all"
): Promise<TopUpOptions> {
  const prior = await existingSample(campaign.id);
  const drawn = new Array<number>(campaign.binCount).fill(0);
  for (const r of prior) {
    if (r.binIndex >= 0 && r.binIndex < campaign.binCount) drawn[r.binIndex]++;
  }
  const remaining = await countByBin(
    campaign.species,
    ctProjects,
    campaign.binCount,
    prior.map((r) => r.identId)
  );
  return { binCount: campaign.binCount, drawn, remaining };
}

export interface TopUpResult extends DrawResult {
  /** The stage the species is in after the top-up. */
  status: string;
}

/**
 * Add `count` more clips to a species that already has its sample, either
 * spread across every score bin or all from one (`binIndex`).
 *
 * The new clips go to the END of the queue (after every existing
 * `order_index`), shuffled among themselves with the same `presentationOrder`
 * so their order still carries no score information. Every rostered reviewer
 * sees them: the review queue is "clips this reviewer has not answered", so
 * nothing about the roster needs touching.
 *
 * A species past review (fitted / unusable / applied) goes back to
 * `reviewing`: there are now clips nobody has judged, and the blinding rules
 * keyed on `isPastReview` must close again for them. The latest fit stays on
 * record and an APPLIED threshold stays active — nothing the portal filters
 * changes until someone re-fits and applies again. `targetSampleSize` grows
 * with the sample, since it is what "N de M" reads.
 */
export async function drawAdditionalCore(
  campaign: typeof birdnetValidationCampaigns.$inferSelect,
  ctProjects: number[] | "all",
  request: { count: number; binIndex: number | null }
): Promise<TopUpResult> {
  if (campaign.status === "abandoned") {
    throw new Error("Esta validación fue descartada");
  }
  if (!campaign.sampledAt) {
    throw new Error("Esta especie todavía no tiene muestra. Use «Extraer muestra» primero.");
  }
  const { count, binIndex } = request;
  if (!Number.isInteger(count) || count < 1 || count > MAX_ADDITIONAL_DRAW) {
    throw new Error(`Indique un número de clips entre 1 y ${MAX_ADDITIONAL_DRAW}`);
  }
  if (
    binIndex !== null &&
    (!Number.isInteger(binIndex) || binIndex < 0 || binIndex >= campaign.binCount)
  ) {
    throw new Error("Banda de puntuación no válida");
  }

  const prior = await existingSample(campaign.id);
  const excludeIds = prior.map((r) => r.identId);
  const available = await countByBin(
    campaign.species,
    ctProjects,
    campaign.binCount,
    excludeIds
  );
  const allocated = planAdditionalDraw(available, count, binIndex);

  if (allocated.every((n) => n === 0)) {
    throw new Error(
      binIndex === null
        ? "No quedan detecciones sin muestrear de esta especie"
        : "No quedan detecciones sin muestrear en esta banda"
    );
  }

  const candidates = await drawAllocated(
    {
      species: campaign.species,
      ctProjects,
      binCount: campaign.binCount,
      target: count,
      seed: campaign.seed,
      excludeIds,
    },
    allocated
  );
  if (candidates.length === 0) {
    throw new Error("No quedan detecciones sin muestrear de esta especie");
  }

  const withHabitat = await attachHabitat(candidates);
  const ordered = presentationOrder(withHabitat, campaign.seed);

  // Appended after the highest existing position, not after the row count —
  // `order_index` need not be dense.
  const [maxRow] = await db
    .select({ max: sql<number | null>`MAX(${birdnetValidationSamples.orderIndex})` })
    .from(birdnetValidationSamples)
    .where(eq(birdnetValidationSamples.campaignId, campaign.id));
  const offset = maxRow?.max == null ? 0 : Number(maxRow.max) + 1;

  const nextStatus = isPastReview(campaign.status) ? "reviewing" : campaign.status;

  db.transaction((tx) => {
    ordered.forEach((c, i) => {
      tx.insert(birdnetValidationSamples)
        .values({
          campaignId: campaign.id,
          audioIdentificationId: c.audioIdentificationId,
          confidence: c.confidence,
          binIndex: c.binIndex,
          deploymentId: c.deploymentId,
          siteName: c.siteName,
          habitat: c.habitat,
          orderIndex: offset + i,
        })
        .run();
    });
    tx.update(birdnetValidationCampaigns)
      .set({
        status: nextStatus as typeof campaign.status,
        targetSampleSize: prior.length + ordered.length,
      })
      .where(eq(birdnetValidationCampaigns.id, campaign.id))
      .run();
  });

  return { inserted: ordered.length, available, allocated, status: nextStatus };
}
