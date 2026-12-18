/**
 * Byte-bounded batching for audio jobs. Pure — no server-only imports, so it
 * is unit-testable on its own.
 *
 * Why bytes and not a file count: most recorders write 1-minute WAVs (~6 MB),
 * but a recorder left in continuous mode writes 1-hour WAVs (~340 MB). A fixed
 * count of 1000 files was ~6 GB for the first kind and the whole 35 GB
 * deployment for the second — deployment 596 filled the 193 GB root disk on
 * 2026-12-18 and crashed the portal.
 */

/** Assumed size for audio rows whose `file_size` is null/0. Deliberately the
 * size of a 1-hour 48 kHz mono WAV, so an unknown file is never underestimated. */
export const AUDIO_NULL_SIZE_FALLBACK_BYTES = 350 * 1024 * 1024;

export function audioFileBytes(
  fileSize: number | null | undefined,
  fallback: number = AUDIO_NULL_SIZE_FALLBACK_BYTES,
): number {
  return fileSize && fileSize > 0 ? fileSize : fallback;
}

/**
 * Split files into consecutive batches holding at most `budgetBytes` and at
 * most `maxFiles` each. A single file bigger than the budget gets a batch of
 * its own. Order is preserved.
 */
export function groupAudioFilesIntoChunks<T extends { fileSize: number | null }>(
  files: T[],
  budgetBytes: number,
  maxFiles: number,
  fallback: number = AUDIO_NULL_SIZE_FALLBACK_BYTES,
): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let acc = 0;
  for (const file of files) {
    const size = audioFileBytes(file.fileSize, fallback);
    if (current.length > 0 && (acc + size > budgetBytes || current.length >= maxFiles)) {
      chunks.push(current);
      current = [];
      acc = 0;
    }
    current.push(file);
    acc += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}
