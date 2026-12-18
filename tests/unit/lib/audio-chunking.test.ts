import { describe, it, expect } from "vitest";
import {
  AUDIO_NULL_SIZE_FALLBACK_BYTES,
  groupAudioFilesIntoChunks,
} from "@/lib/audio-chunking";

const MB = 1024 * 1024;
const GB = 1024 * MB;
const files = (n: number, size: number | null) =>
  Array.from({ length: n }, (_, i) => ({ id: i + 1, fileSize: size }));

describe("groupAudioFilesIntoChunks", () => {
  it("keeps 1-hour continuous recordings within the byte budget (deployment 596)", () => {
    // 105 × ~340 MB = ~35 GB: under the old count-only batching this was ONE batch.
    const chunks = groupAudioFilesIntoChunks(files(105, 340 * MB), 5 * GB, 1000);
    expect(chunks.length).toBe(Math.ceil(105 / 15));
    for (const c of chunks) {
      expect(c.reduce((s, f) => s + (f.fileSize ?? 0), 0)).toBeLessThanOrEqual(5 * GB);
    }
    expect(chunks.flat().map((f) => f.id)).toEqual(files(105, 1).map((f) => f.id));
  });

  it("still caps the file count for small 1-minute recordings", () => {
    const chunks = groupAudioFilesIntoChunks(files(2500, 6 * MB), 50 * GB, 1000);
    expect(chunks.map((c) => c.length)).toEqual([1000, 1000, 500]);
  });

  it("gives a file larger than the budget its own batch", () => {
    const chunks = groupAudioFilesIntoChunks(
      [{ fileSize: 100 * MB }, { fileSize: 3 * GB }, { fileSize: 100 * MB }],
      1 * GB,
      1000,
    );
    expect(chunks.map((c) => c.length)).toEqual([1, 1, 1]);
  });

  it("assumes unknown sizes are a full 1-hour file", () => {
    const budget = AUDIO_NULL_SIZE_FALLBACK_BYTES * 2;
    const chunks = groupAudioFilesIntoChunks(files(5, null), budget, 1000);
    expect(chunks.map((c) => c.length)).toEqual([2, 2, 1]);
  });

  it("returns no batches for no files", () => {
    expect(groupAudioFilesIntoChunks([], GB, 1000)).toEqual([]);
  });
});
