/**
 * The all-detections species CSV. Properties under test: nothing is dropped for
 * its score or review state, a detection a person corrected TO the species is
 * included, `passes_threshold` follows the portal's own filter (including an
 * applied per-species threshold), validation answers attach to sampled rows,
 * and the landowner `site_name` never appears.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { createTestDb, setupIntegrationDbMock, testDbRef, type TestDb } from "../helpers/test-db";

setupIntegrationDbMock();
vi.mock("server-only", () => ({}));

let db: TestDb;
let deploymentId: number;
let ctProjectId: number;

const SPECIES = "Ramphastos ambiguus";
const OTHER = "Pteroglossus torquatus";

function seed(species: string, confidence: number, extra: Partial<typeof schema.audioIdentifications.$inferInsert> = {}) {
  const [file] = db
    .insert(schema.audioFiles)
    .values({
      deploymentId,
      filename: `EXP_20260210_0${Math.floor(confidence * 9)}0000.flac`,
      driveFileId: `drive-${Math.random()}`,
      duration: 60,
    })
    .returning()
    .all();
  const [det] = db
    .insert(schema.audioDetections)
    .values({ audioFileId: file.id, startTime: 3, endTime: 6, minFreq: 0, maxFreq: 15000, confidence })
    .returning()
    .all();
  const [ident] = db
    .insert(schema.audioIdentifications)
    .values({ audioDetectionId: det.id, species, confidence, ...extra })
    .returning()
    .all();
  return ident.id;
}

async function readCsv(stream: ReadableStream<Uint8Array>): Promise<string[][]> {
  const text = await new Response(stream).text();
  return text
    .replace(/^﻿/, "")
    .trim()
    .split("\n")
    .map((l) => l.split(","));
}

beforeEach(() => {
  db = createTestDb();
  testDbRef.current = db;
  const [ct] = db.insert(schema.cameraTrapProjects).values({ name: "ExportProject" }).returning().all();
  ctProjectId = ct.id;
  const [dep] = db
    .insert(schema.deployments)
    .values({
      projectId: "camera-trap",
      name: "EXP-001_V1",
      siteName: "EXP-001 - Fulano de Tal",
      status: "scanned",
      cameraTrapProjectId: ct.id,
    })
    .returning()
    .all();
  deploymentId = dep.id;
});

describe("species export", () => {
  it("exports every detection with what the portal would do with it", async () => {
    const low = seed(SPECIES, 0.15);
    const high = seed(SPECIES, 0.95);
    const rejected = seed(SPECIES, 0.9, { verificationStatus: "rejected" });
    const correctedIn = seed(OTHER, 0.2, { verificationStatus: "corrected", correctedSpecies: SPECIES });
    seed(OTHER, 0.99); // a different species entirely: not exported

    // A sampled clip with two reviewers' answers.
    const [campaign] = db
      .insert(schema.birdnetValidationCampaigns)
      .values({ species: SPECIES, createdBy: "a@b.org", seed: 1, status: "reviewing" })
      .returning()
      .all();
    const [sample] = db
      .insert(schema.birdnetValidationSamples)
      .values({ campaignId: campaign.id, audioIdentificationId: low, confidence: 0.15, binIndex: 0, orderIndex: 0 })
      .returning()
      .all();
    db.insert(schema.birdnetValidationReviews)
      .values([
        { sampleId: sample.id, reviewerEmail: "a@b.org", outcome: "correct", reviewedAt: new Date() },
        { sampleId: sample.id, reviewerEmail: "c@d.org", outcome: "incorrect", reviewedAt: new Date() },
      ])
      .run();

    const mod = await import("@/lib/audio-species-export");
    const ids = mod.collectSpeciesExportIds({ species: SPECIES, ctProjects: [ctProjectId], projectId: null });
    expect(new Set(ids)).toEqual(new Set([low, high, rejected, correctedIn]));

    const [header, ...rows] = await readCsv(
      mod.speciesExportStream(ids, {
        species: SPECIES,
        commonName: "Yellow-throated Toucan",
        spanishName: null,
        globalThreshold: 0.7,
        // An applied threshold below the global one keeps the 0.15 clip out
        // but would keep a 0.2 BirdNET-unverified one.
        speciesThresholds: new Map([[SPECIES, 0.5]]),
        habitatMap: new Map([["EXP-001", "bosque maduro"]]),
        validation: mod.loadValidationTallies(SPECIES),
      })
    );
    const col = (name: string) => header.indexOf(name);
    const byId = new Map(rows.map((r) => [Number(r[col("audio_identification_id")]), r]));

    expect(rows).toHaveLength(4);
    expect(byId.get(low)![col("passes_threshold")]).toBe("false");
    expect(byId.get(low)![col("threshold")]).toBe("0.5");
    expect(byId.get(high)![col("passes_threshold")]).toBe("true");
    expect(byId.get(rejected)![col("passes_threshold")]).toBe("false");
    expect(byId.get(rejected)![col("verification_status")]).toBe("rejected");
    expect(byId.get(correctedIn)![col("passes_threshold")]).toBe("true");
    expect(byId.get(correctedIn)![col("birdnet_species")]).toBe(OTHER);

    expect(byId.get(low)![col("validation_sampled")]).toBe("true");
    expect(byId.get(low)![col("validation_n_correct")]).toBe("1");
    expect(byId.get(low)![col("validation_n_incorrect")]).toBe("1");
    expect(byId.get(high)![col("validation_sampled")]).toBe("false");
    expect(byId.get(high)![col("validation_n_correct")]).toBe("");

    expect(byId.get(high)![col("site_id")]).toBe("EXP-001");
    expect(byId.get(high)![col("habitat")]).toBe("bosque maduro");
    expect(rows.flat().join(",")).not.toContain("Fulano");
  });

  it("stays inside the caller's project scope", async () => {
    seed(SPECIES, 0.5);
    const mod = await import("@/lib/audio-species-export");
    expect(mod.collectSpeciesExportIds({ species: SPECIES, ctProjects: [], projectId: null })).toEqual([]);
    expect(mod.collectSpeciesExportIds({ species: SPECIES, ctProjects: [ctProjectId + 1], projectId: null })).toEqual([]);
  });
});
