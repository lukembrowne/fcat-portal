/**
 * The free-disk gate in `ensureAudioCached` — the single choke point every
 * audio download goes through. Deployment 596 (1-hour continuous WAVs, 35 GB)
 * filled the 193 GB root disk on 2026-12-18 because nothing checked free space.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as schema from "@/db/schema";
import { eq } from "drizzle-orm";
import {
  createTestDb,
  testDbRef,
  setupIntegrationDbMock,
  type TestDb,
} from "../helpers/test-db";

setupIntegrationDbMock();

const mockDownloadFile = vi.fn(async () => {});
vi.mock("@/lib/drive-client", () => ({
  downloadFile: (...args: unknown[]) => mockDownloadFile(...(args as [])),
}));

const mockFreeBytes = vi.fn<() => Promise<number | null>>();
vi.mock("@/lib/drive-downloader", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/drive-downloader")>();
  return { ...actual, getFreeDiskBytes: () => mockFreeBytes() };
});

const { ensureAudioCached } = await import("@/lib/audio-cache");
const { InsufficientDiskError } = await import("@/lib/drive-downloader");

const GB = 1024 * 1024 * 1024;
let db: TestDb;
let fileId: number;

beforeEach(() => {
  vi.clearAllMocks();
  db = createTestDb();
  testDbRef.current = db;
  const [dep] = db
    .insert(schema.deployments)
    .values({ projectId: "camera-trap", name: "DISK-001_V1", status: "scanned" })
    .returning()
    .all();
  const [file] = db
    .insert(schema.audioFiles)
    .values({
      deploymentId: dep.id,
      // Unique name so a leftover cache file from another run can't short-circuit.
      filename: `disk-guard-${Date.now()}-${Math.random()}.wav`,
      driveFileId: "drive_big",
      fileSize: 340 * 1024 * 1024,
    })
    .returning()
    .all();
  fileId = file.id;
});

describe("ensureAudioCached disk gate", () => {
  it("refuses a download that would eat into the 20 GB margin, without touching Drive", async () => {
    mockFreeBytes.mockResolvedValue(20 * GB);
    const err = await ensureAudioCached(fileId).catch((e) => e);
    expect(err).toBeInstanceOf(InsufficientDiskError);
    expect((err as Error).message).toContain("Espacio en disco insuficiente");
    expect(mockDownloadFile).not.toHaveBeenCalled();
    const [row] = db
      .select()
      .from(schema.audioFiles)
      .where(eq(schema.audioFiles.id, fileId))
      .all();
    expect(row.cachePath).toBeNull();
  });

  it("downloads when there is room above the margin", async () => {
    mockFreeBytes.mockResolvedValue(40 * GB);
    const cachePath = await ensureAudioCached(fileId);
    expect(mockDownloadFile).toHaveBeenCalledTimes(1);
    expect(cachePath).toMatch(/disk-guard-.*\.wav$/);
  });

  it("does not block when free disk can't be measured", async () => {
    mockFreeBytes.mockResolvedValue(null);
    await ensureAudioCached(fileId);
    expect(mockDownloadFile).toHaveBeenCalledTimes(1);
  });
});
