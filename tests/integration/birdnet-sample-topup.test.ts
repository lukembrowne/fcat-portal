/**
 * Topping up a species' validation sample ("Añadir clips").
 *
 * The properties under test: a top-up never re-draws a clip already in the
 * sample, a bin-restricted top-up draws from that bin only and stops at what
 * is left in it, the new clips queue after the existing ones, and a species
 * past review goes back to `reviewing` WITHOUT touching an applied threshold.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { mockRequirePermission, setupAuthMocks, testUser } from "../helpers/mock-auth";
import {
  createTestDb,
  setupIntegrationDbMock,
  testDbRef,
  type TestDb,
} from "../helpers/test-db";

setupAuthMocks();
setupIntegrationDbMock();

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/habitat-lookup", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/habitat-lookup")>()),
  loadSiteHabitatMap: async () => new Map<string, string>(),
}));
vi.mock("@/lib/camera-trap-auth", () => ({
  getUserCameraTrapProjects: vi.fn(async () => "all"),
}));
const mockRecordEvent = vi.fn(async (input: Record<string, unknown>) => {
  void input;
});
vi.mock("@/lib/system-events", () => ({
  recordEvent: (input: Record<string, unknown>) => mockRecordEvent(input),
}));

let db: TestDb;
const deploymentIds: number[] = [];

const SPECIES = "Ramphastos ambiguus";

/** `n` detections at `confidence` on every deployment. */
function seed(confidence: number, n: number) {
  for (const deploymentId of deploymentIds) {
    for (let i = 0; i < n; i++) {
      const [file] = db
        .insert(schema.audioFiles)
        .values({
          deploymentId,
          filename: `TOP_20260210_120000_${confidence}_${i}_${Math.random()}.flac`,
          driveFileId: `drive-${Math.random()}`,
          duration: 60,
        })
        .returning()
        .all();
      const [detection] = db
        .insert(schema.audioDetections)
        .values({
          audioFileId: file.id,
          startTime: 10,
          endTime: 13,
          minFreq: 0,
          maxFreq: 15000,
          confidence,
        })
        .returning()
        .all();
      db.insert(schema.audioIdentifications)
        .values({ audioDetectionId: detection.id, species: SPECIES, confidence })
        .run();
    }
  }
}

async function actions() {
  return import("@/app/audio/validacion/actions");
}

async function newCampaign(targetSampleSize: number) {
  const { createCampaign } = await actions();
  const result = await createCampaign({ species: SPECIES, targetSampleSize });
  if (!result.success) throw new Error(result.error);
  return result.data.campaignId;
}

function samples(campaignId: number) {
  return db
    .select()
    .from(schema.birdnetValidationSamples)
    .where(eq(schema.birdnetValidationSamples.campaignId, campaignId))
    .all();
}

function campaignRow(campaignId: number) {
  return db
    .select()
    .from(schema.birdnetValidationCampaigns)
    .where(eq(schema.birdnetValidationCampaigns.id, campaignId))
    .get()!;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequirePermission.mockResolvedValue(testUser);
  db = createTestDb();
  testDbRef.current = db;
  deploymentIds.length = 0;

  const [ctProject] = db
    .insert(schema.cameraTrapProjects)
    .values({ name: "TopUpTestProject" })
    .returning()
    .all();
  for (let i = 0; i < 3; i++) {
    const [deployment] = db
      .insert(schema.deployments)
      .values({
        projectId: "camera-trap",
        name: `TOP-00${i}`,
        siteName: `TOP-00${i}`,
        status: "scanned",
        cameraTrapProjectId: ctProject.id,
      })
      .returning()
      .all();
    deploymentIds.push(deployment.id);
  }
});

describe("drawAdditionalSample", () => {
  it("adds clips across bins without re-drawing any, queued after the existing ones", async () => {
    // 3 sites x 5 = 15 detections in each of bins 0, 4 and 8.
    seed(0.15, 5);
    seed(0.55, 5);
    seed(0.95, 5);
    const id = await newCampaign(9);
    const before = samples(id);
    expect(before).toHaveLength(9);
    const maxBefore = Math.max(...before.map((s) => s.orderIndex));

    const { drawAdditionalSample } = await actions();
    const result = await drawAdditionalSample(id, 12, null);

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.inserted).toBe(12);

    const after = samples(id);
    expect(after).toHaveLength(21);
    const identIds = after.map((s) => s.audioIdentificationId);
    expect(new Set(identIds).size).toBe(identIds.length);

    const added = after.filter((s) => !before.some((b) => b.id === s.id));
    expect(Math.min(...added.map((s) => s.orderIndex))).toBeGreaterThan(maxBefore);
    // Spread evenly over the three populated bins.
    const perBin = [0, 4, 8].map((b) => added.filter((s) => s.binIndex === b).length);
    expect(perBin).toEqual([4, 4, 4]);

    expect(campaignRow(id).targetSampleSize).toBe(21);
    expect(mockRecordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "birdnet_validation_sample_extended" })
    );
  });

  it("draws only from the chosen bin, stopping at what is left there", async () => {
    seed(0.15, 5); // 15 in bin 0
    seed(0.95, 5); // 15 in bin 8
    const id = await newCampaign(6); // 3 from each bin

    const { drawAdditionalSample, getTopUpOptions } = await actions();
    const options = await getTopUpOptions(id);
    expect(options.success && options.data.remaining[0]).toBe(12);

    const result = await drawAdditionalSample(id, 100, 0);
    expect(result.success && result.data.inserted).toBe(12);

    const added = samples(id).filter((s) => s.binIndex === 0);
    expect(added).toHaveLength(15);
    expect(samples(id).filter((s) => s.binIndex === 8)).toHaveLength(3);

    // Bin 0 is now exhausted.
    const again = await drawAdditionalSample(id, 10, 0);
    expect(again.success).toBe(false);
    if (!again.success) expect(again.error).toMatch(/esta banda/);
  });

  it("keeps the site spread inside a bin", async () => {
    seed(0.15, 5);
    const id = await newCampaign(3); // one per site
    const { drawAdditionalSample } = await actions();
    await drawAdditionalSample(id, 3, 0);

    const perSite = deploymentIds.map(
      (d) => samples(id).filter((s) => s.deploymentId === d).length
    );
    expect(perSite).toEqual([2, 2, 2]);
  });

  it("sends an applied species back to reviewing and leaves its threshold active", async () => {
    seed(0.15, 5);
    seed(0.95, 5);
    const id = await newCampaign(6);
    db.update(schema.birdnetValidationCampaigns)
      .set({ status: "applied" })
      .where(eq(schema.birdnetValidationCampaigns.id, id))
      .run();
    const [threshold] = db
      .insert(schema.birdnetSpeciesThresholds)
      .values({
        campaignId: id,
        species: SPECIES,
        nReviewed: 6,
        nCorrect: 4,
        thresholdConf95: 0.6,
        isActive: true,
      })
      .returning()
      .all();

    const { drawAdditionalSample } = await actions();
    const result = await drawAdditionalSample(id, 4, null);

    expect(result.success && result.data.status).toBe("reviewing");
    expect(campaignRow(id).status).toBe("reviewing");
    const after = db
      .select()
      .from(schema.birdnetSpeciesThresholds)
      .where(eq(schema.birdnetSpeciesThresholds.id, threshold.id))
      .get()!;
    expect(after.isActive).toBe(true);
  });

  it("refuses an abandoned species, a species with no sample, and a bad count", async () => {
    seed(0.15, 5);
    const { drawAdditionalSample } = await actions();

    const id = await newCampaign(3);
    expect((await drawAdditionalSample(id, 0, null)).success).toBe(false);
    expect((await drawAdditionalSample(id, 5, 9)).success).toBe(false);

    db.update(schema.birdnetValidationCampaigns)
      .set({ status: "abandoned" })
      .where(eq(schema.birdnetValidationCampaigns.id, id))
      .run();
    expect((await drawAdditionalSample(id, 5, null)).success).toBe(false);

    db.update(schema.birdnetValidationCampaigns)
      .set({ status: "draft", sampledAt: null })
      .where(eq(schema.birdnetValidationCampaigns.id, id))
      .run();
    const draft = await drawAdditionalSample(id, 5, null);
    expect(draft.success).toBe(false);
    if (!draft.success) expect(draft.error).toMatch(/Extraer muestra/);
  });
});
