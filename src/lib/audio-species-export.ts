/**
 * CSV of EVERY BirdNET detection of one species — validated or not, above or
 * below any threshold — for the "Explorar por especie" page.
 *
 * Asked for for species like the toucans, where reviewers are confident ~100%
 * of detections are correct and want the whole set for analysis, not only the
 * ~200 clips that went through validation.
 *
 * WHICH ROWS. Every identification BirdNET predicted as the species, plus every
 * row a person corrected TO it. Nothing is filtered by confidence or
 * verification status; instead each row says what the portal would do with it:
 *  - `verification_status` / `corrected_species` — a row BirdNET called X but a
 *    person relabelled is still here, with the label it was given.
 *  - `passes_threshold` — whether the portal's filter keeps it, computed by the
 *    SAME `applySpeciesConfidenceFilter` fragment every count uses, so this
 *    column cannot drift from what the species page shows. `threshold` is the
 *    value applied to that row (the species' validated threshold if one is
 *    applied, else the global one).
 *  - `validation_*` — for clips drawn into this species' validation sample,
 *    every reviewer's answer counted (UNBLINDED, like the correct-detections
 *    export). Empty for detections that were never sampled.
 *
 * NO LANDOWNER NAMES: `biochoco_deployments.site_name` carries them, so only
 * the deployment name and the `site_id` derived from it are exported.
 *
 * STREAMED. A common species is large (Ramphastos ambiguus: ~174k rows), so
 * the ids are collected once in output order and the rows are read and written
 * in chunks rather than materialised as one string.
 */

import "server-only";

import { sql } from "drizzle-orm";

import { db } from "@/db";
import {
  applySpeciesConfidenceFilter,
  canonicalThreshold,
} from "@/lib/audio-confidence";
import {
  ECUADOR_UTC_OFFSET,
  withinWindow,
} from "@/lib/birdnet-validation/correct-export";
import { recordingInstant } from "@/lib/birdnet-validation/clip-geometry";
import { deploymentScopeSql } from "@/lib/birdnet-validation/query-helpers";
import type { SpeciesThresholdMap } from "@/lib/birdnet-validation/threshold-map";
import type { getUserCameraTrapProjects } from "@/lib/camera-trap-auth";
import {
  extractSiteIdFromDeploymentName,
  resolveHabitatForDeployment,
  UNKNOWN_HABITAT_KEY,
  type HabitatMap,
} from "@/lib/habitat-lookup";

const CHUNK_SIZE = 2000;

export const SPECIES_EXPORT_COLUMNS = [
  "species_scientific",
  "species_common_en",
  "species_common_es",
  "birdnet_species",
  "verification_status",
  "corrected_species",
  "detection_datetime_local",
  "detection_datetime_iso",
  "detection_date",
  "detection_time",
  "site_id",
  "deployment_name",
  "deployment_id",
  "project",
  "latitude",
  "longitude",
  "habitat",
  "in_deployment_window",
  "recording_file",
  "detection_start_s",
  "detection_end_s",
  "birdnet_confidence",
  "threshold",
  "passes_threshold",
  "model_version",
  "validation_sampled",
  "validation_n_correct",
  "validation_n_incorrect",
  "validation_n_uncertain",
  "validation_status",
  "drive_file_id",
  "audio_identification_id",
  "detection_id",
] as const;

export interface SpeciesExportRow {
  identId: number;
  birdnetSpecies: string;
  verificationStatus: string;
  correctedSpecies: string | null;
  confidence: number | null;
  modelVersion: string | null;
  passes: boolean;
  detectionId: number;
  startTime: number;
  endTime: number;
  filename: string;
  driveFileId: string | null;
  deploymentId: number | null;
  deploymentName: string | null;
  deploymentSiteName: string | null;
  latitude: number | null;
  longitude: number | null;
  validStart: string | null;
  validEnd: string | null;
  projectName: string | null;
}

export interface ValidationTally {
  nCorrect: number;
  nIncorrect: number;
  nUncertain: number;
  status: string;
}

export interface SpeciesExportContext {
  species: string;
  commonName: string | null;
  spanishName: string | null;
  globalThreshold: number;
  speciesThresholds: SpeciesThresholdMap;
  habitatMap: HabitatMap;
  validation: Map<number, ValidationTally>;
}

function csvVal(val: string | number | boolean | null | undefined): string {
  if (val === null || val === undefined || val === "") return "";
  const str = String(val);
  return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

/** The threshold the portal's filter compares this row's score against. */
function thresholdFor(ctx: SpeciesExportContext, birdnetSpecies: string): number {
  const own = ctx.speciesThresholds.get(birdnetSpecies);
  return own != null && Number.isFinite(own) ? own : canonicalThreshold(ctx.globalThreshold);
}

/** One CSV line (no trailing newline). Pure, for testing. */
export function formatSpeciesExportRow(r: SpeciesExportRow, ctx: SpeciesExportContext): string {
  const local = recordingInstant(r.filename, r.startTime);
  const [date, time] = local ? local.split(" ") : [null, null];
  const live = r.deploymentName
    ? resolveHabitatForDeployment(
        { siteName: r.deploymentSiteName, deploymentName: r.deploymentName },
        ctx.habitatMap
      )
    : UNKNOWN_HABITAT_KEY;
  const inWindow = withinWindow(local, r.validStart, r.validEnd);
  const v = ctx.validation.get(r.identId);

  return [
    ctx.species,
    ctx.commonName,
    ctx.spanishName,
    r.birdnetSpecies,
    r.verificationStatus,
    r.correctedSpecies,
    local,
    local ? `${local.replace(" ", "T")}${ECUADOR_UTC_OFFSET}` : null,
    date,
    time,
    r.deploymentName ? extractSiteIdFromDeploymentName(r.deploymentName) : null,
    r.deploymentName,
    r.deploymentId,
    r.projectName,
    r.latitude,
    r.longitude,
    live === UNKNOWN_HABITAT_KEY ? null : live,
    inWindow === null ? null : inWindow ? "true" : "false",
    r.filename,
    r.startTime,
    r.endTime,
    r.confidence,
    thresholdFor(ctx, r.birdnetSpecies),
    r.passes ? "true" : "false",
    r.modelVersion,
    v ? "true" : "false",
    v?.nCorrect,
    v?.nIncorrect,
    v?.nUncertain,
    v?.status,
    r.driveFileId,
    r.identId,
    r.detectionId,
  ]
    .map(csvVal)
    .join(",");
}

/** Rows BirdNET called `species`, plus rows a person corrected to it. */
function speciesPredicate(species: string) {
  return sql`(audio_identifications.species = ${species}
    OR (audio_identifications.verification_status = 'corrected'
        AND audio_identifications.corrected_species = ${species}))`;
}

function projectPredicate(projectId: number | null) {
  return projectId == null ? sql`1 = 1` : sql`d.ct_project_id = ${projectId}`;
}

/** Every matching identification id, in output order (deployment, file, time). */
export function collectSpeciesExportIds(opts: {
  species: string;
  ctProjects: Awaited<ReturnType<typeof getUserCameraTrapProjects>>;
  projectId: number | null;
}): number[] {
  const rows = db.all<{ id: number }>(sql`
    SELECT audio_identifications.id AS id
      FROM audio_identifications
      JOIN audio_detections ad ON ad.id = audio_identifications.audio_detection_id
      JOIN audio_files af ON af.id = ad.audio_file_id
      LEFT JOIN biochoco_deployments d ON d.id = af.deployment_id
     WHERE ${speciesPredicate(opts.species)}
       AND ${deploymentScopeSql(opts.ctProjects)}
       AND ${projectPredicate(opts.projectId)}
     ORDER BY d.name, af.filename, ad.start_time, audio_identifications.id
  `);
  return rows.map((r) => Number(r.id));
}

interface RawRow {
  id: number;
  species: string;
  verification_status: string;
  corrected_species: string | null;
  confidence: number | null;
  model_version: string | null;
  passes: number;
  detection_id: number;
  start_time: number;
  end_time: number;
  filename: string;
  drive_file_id: string | null;
  deployment_id: number | null;
  deployment_name: string | null;
  deployment_site_name: string | null;
  latitude: number | null;
  longitude: number | null;
  valid_start: string | null;
  valid_end: string | null;
  project_name: string | null;
}

/** Full rows for a chunk of ids, returned in the order of `ids`. */
export function loadSpeciesExportRows(
  ids: number[],
  ctx: Pick<SpeciesExportContext, "globalThreshold" | "speciesThresholds">
): SpeciesExportRow[] {
  if (ids.length === 0) return [];
  const filter = applySpeciesConfidenceFilter(ctx.globalThreshold, ctx.speciesThresholds);
  const raw = db.all<RawRow>(sql`
    SELECT audio_identifications.id AS id,
           audio_identifications.species AS species,
           audio_identifications.verification_status AS verification_status,
           audio_identifications.corrected_species AS corrected_species,
           audio_identifications.confidence AS confidence,
           audio_identifications.model_version AS model_version,
           CASE WHEN ${filter} THEN 1 ELSE 0 END AS passes,
           ad.id AS detection_id, ad.start_time, ad.end_time,
           af.filename, af.drive_file_id,
           d.id AS deployment_id, d.name AS deployment_name,
           d.site_name AS deployment_site_name, d.latitude, d.longitude,
           d.valid_start, d.valid_end, p.name AS project_name
      FROM audio_identifications
      JOIN audio_detections ad ON ad.id = audio_identifications.audio_detection_id
      JOIN audio_files af ON af.id = ad.audio_file_id
      LEFT JOIN biochoco_deployments d ON d.id = af.deployment_id
      LEFT JOIN ct_projects p ON p.id = d.ct_project_id
     WHERE audio_identifications.id IN (${sql.join(
       ids.map((id) => sql`${id}`),
       sql`, `
     )})
  `);
  const byId = new Map(raw.map((r) => [Number(r.id), r]));
  const out: SpeciesExportRow[] = [];
  for (const id of ids) {
    const r = byId.get(id);
    if (!r) continue; // deleted between the id scan and this read
    out.push({
      identId: id,
      birdnetSpecies: r.species,
      verificationStatus: r.verification_status,
      correctedSpecies: r.corrected_species,
      confidence: r.confidence,
      modelVersion: r.model_version,
      passes: Number(r.passes) === 1,
      detectionId: r.detection_id,
      startTime: r.start_time,
      endTime: r.end_time,
      filename: r.filename,
      driveFileId: r.drive_file_id,
      deploymentId: r.deployment_id,
      deploymentName: r.deployment_name,
      deploymentSiteName: r.deployment_site_name,
      latitude: r.latitude,
      longitude: r.longitude,
      validStart: r.valid_start,
      validEnd: r.valid_end,
      projectName: r.project_name,
    });
  }
  return out;
}

/**
 * Every reviewer's answers per sampled identification, from this species'
 * validations. A species restarted after being discarded can have two
 * validations sharing a detection; the newest one wins.
 */
export function loadValidationTallies(species: string): Map<number, ValidationTally> {
  const rows = db.all<{
    ident_id: number;
    status: string;
    n_correct: number | null;
    n_incorrect: number | null;
    n_uncertain: number | null;
  }>(sql`
    SELECT s.audio_identification_id AS ident_id, c.status AS status,
           SUM(r.outcome = 'correct') AS n_correct,
           SUM(r.outcome = 'incorrect') AS n_incorrect,
           SUM(r.outcome = 'uncertain') AS n_uncertain
      FROM birdnet_validation_samples s
      JOIN birdnet_validation_campaigns c ON c.id = s.campaign_id
      LEFT JOIN birdnet_validation_reviews r ON r.sample_id = s.id
     WHERE c.species = ${species}
     GROUP BY s.id
     ORDER BY c.id DESC
  `);
  const out = new Map<number, ValidationTally>();
  for (const r of rows) {
    const id = Number(r.ident_id);
    if (out.has(id)) continue;
    out.set(id, {
      nCorrect: Number(r.n_correct ?? 0),
      nIncorrect: Number(r.n_incorrect ?? 0),
      nUncertain: Number(r.n_uncertain ?? 0),
      status: r.status,
    });
  }
  return out;
}

/**
 * The CSV as a byte stream: BOM + header, then rows chunk by chunk. Each chunk
 * is one synchronous SQLite read; yielding between them keeps a 174k-row export
 * from holding the event loop for its whole duration.
 */
export function speciesExportStream(
  ids: number[],
  ctx: SpeciesExportContext
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let offset = 0;
  let headerSent = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!headerSent) {
        headerSent = true;
        // BOM first so Excel reads accented names as UTF-8.
        controller.enqueue(encoder.encode("﻿" + SPECIES_EXPORT_COLUMNS.join(",") + "\n"));
        return;
      }
      if (offset >= ids.length) {
        controller.close();
        return;
      }
      const chunk = ids.slice(offset, offset + CHUNK_SIZE);
      offset += CHUNK_SIZE;
      const rows = loadSpeciesExportRows(chunk, ctx);
      if (rows.length > 0) {
        controller.enqueue(
          encoder.encode(rows.map((r) => formatSpeciesExportRow(r, ctx)).join("\n") + "\n")
        );
      }
    },
  });
}
