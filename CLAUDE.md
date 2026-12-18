# FCAT Portal — Project Conventions

## Overview

Internal web application for FCAT staff and collaborators. Domain: `portal.fcat-ecuador.org`. Primarily TypeScript (Next.js) with a camera trap data processing pipeline. The UI is in Spanish (e.g., 'Instalaciones', 'Historial de Procesamiento', 'Herramientas'). Always use Spanish for user-facing strings unless told otherwise.

## Environment

- **Node version**: 22 (required for `better-sqlite3` native module compatibility)
- **Database**: SQLite at `data/portal.db`, WAL mode, singleton connection
- **ML Python venv**: Auto-installed via `uv` at Docker startup into `data/ml-venv/`. Persists across container restarts. Delete `data/ml-venv/` to force reinstall.
- **Dev auth**: Set `DEV_USER_EMAIL` env var — no oauth2-proxy needed locally
- **Super admin**: `SUPER_ADMIN_EMAILS` env var (comma-separated)

## Architecture

- **Auth**: oauth2-proxy → `X-Forwarded-Email` header → middleware → `getCurrentUser()` DB lookup
- **Proxy**: `src/proxy.ts` (Next.js 16 convention, was middleware.ts). Node.js runtime. Header forwarding only — NO DB imports.
- **Nav**: `src/components/sidebar-nav.tsx` is an async Server Component that computes the permission-filtered tree and hands it to the client `SidebarShell`. Keep it a Server Component, not a Client Component or Context provider.
- **Server Actions**: MUST call `requirePermission()` for all operations. No client-side-only hiding.
- **ML pipeline**: No mock fallback. ML works via `ML_PYTHON_PATH` or it fails with a clear error.

## Conventions

- **Language**: Spanish UI strings (hardcoded, no i18n library). English routes (`/camera-trap/`, `/admin/`). **Exception**: the Grant Tracking module (`/grants/**`, `src/lib/grants/**`, grant cron routes + emails) is intentionally in **English** so it can be shared with English-speaking collaborators — do not "fix" it back to Spanish.
- **Types**: Use `ActionResult<T>` discriminated union for all action return types.
- **FormData**: No `as string` casts on `FormData.get()` — always type-check properly.
- **DB singleton**: Module-level variable (not `globalThis` only in dev).
- **Permissions**: `requirePermission(projectId, minRole)` for read/write actions. `requireAdmin()` for admin actions.
- **System events instrumentation**: Any server action, background job, cron, or admin-facing mutation should consider calling `recordEvent()` (from `@/lib/system-events`). Default **yes** for: terminal transitions on `processing_jobs` (use `buildJobCompletionEvent(job)` after the DB update), destructive user actions, admin/permission changes, bulk data uploads, cron job completions, external sync runs. Default **no** for: high-frequency per-row reads/writes (verification clicks, autosaves, status-message ticks) — emit one event at the end of the batch/loop instead. New job types must extend `JOB_LABELS` and `AUDIO_JOB_TYPES` in `src/lib/system-events.ts`; the coverage-guard unit test will fail otherwise.

## Docker

```bash
docker compose up                          # Dev mode with hot reload
docker compose -f docker-compose.yml up --build  # Production build
./deploy.sh                                 # Deploy to DigitalOcean
```

ML Python venv is auto-installed via `uv` on first startup into `data/ml-venv/`.
The venv persists across container restarts. Delete `data/ml-venv/` to force reinstall.
ML becomes available ~2-5 min after first boot (runs in background via `docker-entrypoint.sh`).

When working in this project's Docker environment, always verify that file paths resolve correctly inside the container (not just locally), and test builds with `docker compose build` before committing. Be aware that symlinks, named volumes, and standalone builds behave differently than local dev.

## Database

- Push schema: `node scripts/push-schema.mjs`
- Seed dev data: `npx tsx scripts/seed-dev.ts`

Backups, restore, and retention: see the `db-backup-restore` skill.

When fixing database queries, always check for edge cases where records have NULL foreign keys or were created outside the normal flow (e.g., manual detections with null jobId). Run the fix against real data scenarios, not just the happy path.

## UI Development

- After implementing any UI changes, verify there are no layout regressions (empty space, overflow, alignment shifts) before considering the task complete. Test the component in its full context, not in isolation.
- After implementing any state mutation (deletion, confirmation toggle, processing completion), always ensure the relevant UI caches are invalidated and the UI updates optimistically or refreshes automatically. Check both the immediate component AND related components (e.g., tables, sidebars, history panels) that display derived data.
- **Tables are sortable by default.** Any new data table (or substantial edit to an existing one) must support per-column sorting using the shared `SortIcon` from `@/components/sort-icon`. For SSR/Server Component tables, follow the URL-param pattern in `src/app/research-applications/page.tsx` and `src/app/admin/activity/page.tsx` (`?sortBy=<col>&sortDir=asc|desc`, with a `SORTABLE_COLUMNS` map in the action). For Client Component tables, follow the local-state pattern in `src/app/finance/expenses/expense-table.tsx`. Preserve sort params across pagination and filter changes, and use a stable id tiebreaker in the `orderBy`.

## Git Workflow

- When committing changes, always check `git diff --cached` for unrelated modifications before finalizing. Use `git add -p` (patch staging) when the working tree contains changes from multiple features.
- **Never commit screenshots or other captures of the portal UI** (`.gitignore` blocks `screenshots/` dirs). The UI displays landowner names, precise site coordinates, and staff data — a screenshot leaks them into git history permanently. Docs stay text-only; if an image is truly needed, it must show synthetic/dev-seed data only.
- **Never commit real personal data**: landowner or staff names paired with coordinates, salaries, or other private attributes. Test fixtures use fictional names and synthetic amounts (see `tests/unit/finance-parse-sueldos.test.ts`). The public team roster in `src/app/public/biochoco-overview/content.ts` is the only place real names belong.

## Audio module

- Audio recordings may be `.wav` or `.flac` after the WAV→FLAC compression rollout. All downstream code (BirdNET, indices, stream route, filename parser, spectrogram) must be extension-agnostic. Compressed audio is bit-identical on decode — analyses produce identical results.
- Compressing a deployment: admin → audio page → row action ("Comprimir a FLAC") OR selection toolbar. Uses the headless `src/lib/audio-compression-core.ts` (auth-agnostic; also callable from `scripts/compress-all-audio.mjs`).
- Reverting: admin → audio page → row action ("Revertir compresión"). Restores from the pinned Drive revision (`audio_files.original_drive_revision_id`).
- Single-flight per deployment: at most one of {birdnet, acoustic_indices, audio_analysis, audio_sync, audio_compression, revert_audio_compression} can be pending/processing at a time. Enforced by `findActiveAudioJob` in `src/lib/job-locks.ts`.
- Global concurrency cap: only ONE `audio_compression` job runs at a time across all deployments. Batch-queued jobs wait their turn.
- **The /audio page's per-deployment BirdNET totals are cached process-wide** (`src/lib/audio-deployment-stats-cache.ts`): the GROUP BY over every identification costs ~2 s and no index helps (it's a sum, not a lookup). Keyed by global threshold + applied per-species thresholds, so applying a fitted threshold needs no invalidation. **Any new code that inserts, deletes or re-verifies `audio_detections`/`audio_identifications` must call `invalidateAudioDeploymentStats()`**, or the table shows stale counts for up to the 10-min TTL (the TTL only exists for out-of-process writers like `scripts/remove-stray-audio.mjs`). It lives on `globalThis` because BirdNET jobs resumed at boot run from `instrumentation.ts`'s separate module graph.
- **Audio downloads are disk-bounded.** Recorders in continuous mode write 1-hour WAVs (~340 MB) instead of the usual 1-minute ones (~6 MB), so a file-count batch can be a whole 35 GB deployment (deployment 596 filled the disk on 2026-12-18). `ensureAudioCached` refuses any download that would leave less than `CT_PROCESS_DISK_MARGIN_GB` free, and throws `InsufficientDiskError`. Download loops must rethrow that error, not skip the file. `audio_analysis` batches are capped by bytes (`AUDIO_ANALYSIS_CHUNK_MAX_GB`, default 5, shrunk to free headroom) as well as by count (`AUDIO_ANALYSIS_CHUNK_SIZE`), and a failed batch releases its cache.
- Feature flag: `AUDIO_COMPRESSION_ENABLED=true` must be set in production. Pre-replace WAV revisions are pinned with `keepForever=true` while `AUDIO_KEEP_WAV_REVISION_FOREVER` is unset or "true".

## Camera-trap ML processing

- **Disk-bounded downloads.** `processJobInternal` (`src/app/camera-trap/actions.ts`) never downloads a whole deployment up front if it won't fit free disk. A pre-flight guard (`getFreeDiskBytes`/`diskFits`/`InsufficientDiskError` in `src/lib/drive-downloader.ts`) fails a too-big job cleanly (Spanish message) instead of filling the disk. When the pending download exceeds free disk, processing runs **chunked**: download → ML → release one byte-budgeted chunk at a time (`src/lib/chunked-image-processor.ts`), so peak `data/cache/ct-images/{id}` ≈ one chunk. Full-res files are deleted after each chunk's ML; detections + thumbnails persist and the image proxy falls back to Drive.
- **Knobs:** `CT_PROCESS_DISK_MARGIN_GB` (default 20, free-disk headroom — protects co-tenant containers), `CT_PROCESS_CHUNK_MAX_GB` (default 10, the *largest* chunk — `chunkBudgetBytes` shrinks it to the free headroom above the margin, and the job only fails when under 1 GB fits; a fixed 10 GB once failed a 9.1 GB deployment with 8.2 GB of headroom), `CT_PROCESS_CHUNKING_ENABLED` (default true; set `false` as an emergency lever to revert to bulk + guard — big deployments then fail cleanly instead of chunking). `CT_IMAGE_CACHE_MAX_GB` (default 30) gates *other* deployments' caches only, NOT the active one.
- **`getFreeDiskBytes` is fail-closed**: returns `null` when statfs can't measure, and the decision treats `null` as "doesn't fit" — never permit an unbounded bulk download on a measurement glitch (that recreated the 2026-05-25 outage).
- The warm model server is reused across per-chunk `runMLPredictions` calls (no reload). Chunked ML passes `progressOffset`/`progressTotal` so `processedImages` stays monotonic. `recoverStuckJobs` nulls any reset image's `path` whose file is missing on disk (chunked runs delete cache files), so resume re-downloads only what's gone and never re-ML's `processed` images.

## Camera-trap training exports

- **No picture of a person is ever exported, at any threshold.** `isHumanLabel` (`src/lib/species-filters.ts`) is a denylist over the label string — `Homo sapiens` and every binomial under the genus, plus `person`/`human`/`humano`/`persona`, normalized for case, accents and punctuation. `collectExportCandidates` drops matching rows before anything counts them, and `exportTrainingDataset` re-checks the write set and aborts rather than shipping a partial archive. The species-lookup rule (`isRealSpecies`, `type = 'system'`) is NOT sufficient on its own: the exporter never joins `biochoco_species`, `type` is editable data, and an imported corpus brings its own vocabulary (`person`). Nothing about this is a threshold — the count is reported in the preview and in the manifest's `excludedHumanCrops` so the exclusion is visible, never inferred from an absence.
- **Why it needed to be a hard rule**: MegaDetector class 1 is a person, but `assignSpecies` PROMOTES a person box to class 0 when a reviewer labels it, so `detection_class = 0` does not mean "not a person". The only thing that had ever kept human crops out was `minExamples` (a free-text field in the export form) — at 30 it did not, and `homo_sapiens` is a training class in the v1 and v2 manifests.
- Reviewers should keep labelling people as `Homo sapiens`; that label is what the exclusion reads. Do not hide it from the annotation picker.
- **MegaDetector classes are 0 = animal, 1 = person, 2 = vehicle** (`scripts/model-server.py` runs the classifier on class 0 only). The Camtrap DP route (`/api/camera-trap/export`) maps 1 → `human` and 2 → `vehicle` (an off-by-one here once typed all 5,569 person boxes as `animal`), and types a `Homo sapiens`-labelled box as `human` regardless of its class, so `scientificName` stays empty for it.

## Multi-Shared-Drive fan-out

- Camera-trap deployment folders fan out across multiple Google Shared Drives to stay under Google's **500,000-item-per-drive** cap. Registry table: `shared_drives` (+ `shared_drive_reservations` tokens). Each deployment's drive is recorded on `biochoco_deployments.shared_drive_id` (nullable FK).
- **Project-scoped: one project per drive.** `shared_drives.camera_trap_project_id` (FK `ct_projects`) ties each drive to exactly ONE camera-trap project; a project's drive pool = all its rows. Routing (`selectAndReserveSlot(projectId)`) and discovery (`getDiscoveryRootsForProject(projectId, fallbackRoot)`) are scoped to the project, so a project NEVER spills into or discovers another project's drive (no cross-contamination). A big project (BioChoco) spans several drives; small projects use one each. A drive with NULL project is never selected/discovered (assign it in the admin UI).
- **Two feature flags, both default OFF, flipped independently** (discovery first): `SHARED_DRIVE_DISCOVERY_ENABLED` gates the per-project union discovery scan; `SHARED_DRIVE_ROUTING_ENABLED` gates capacity-based routing of new folders. When OFF, behavior is the legacy per-project-root path — no change.
- **`shared_drives` stores TWO Drive identifiers**: `drive_id` (the `0A…` Shared Drive ID — used for `drives.get` / `files.list?driveId` / `changes.list` capacity ops) and `root_folder_id` (the folder NEW deployment folders are created under, and that discovery scans). For `fcat-biochoco` the root is the legacy `CAMERA_TRAP_ROOT_FOLDER_ID` subfolder; for a fresh dedicated drive it defaults to the drive root (== `drive_id`). Do not conflate them.
- **Two-counter capacity model**: `reconciled_count` (Drive API ground truth, nightly `changes.list` delta + weekly Sunday full `files.list`) + `pending_reservations_count` (in-flight reservations, `DEPLOYMENT_QUOTA`=40k each). Selector picks the project's fullest-but-under-85% drive; `effective = reconciled + pending`. The DB-derived file sum is NOT used for routing (under-counts frames/trash/manual uploads).
- Selection (`selectAndReserveSlot`) is a synchronous better-sqlite3 transaction (atomic `UPDATE … RETURNING` filtered by `camera_trap_project_id`, `ORDER BY (reconciled+pending) DESC, id ASC`). Folder-create failure releases the reservation by token (`releaseReservation`); a TOCTOU re-check (`getDriveStatus`) runs between selection and the Drive write. Reconcile absorbs pre-scan tokens by timestamp.
- **Provisioning is guided-manual with provision-ahead alerts**: the SA can't create Shared Drives (Workspace-admin gated). The nightly reconcile emits per-project `project_provision_ahead` events (warn) when a project has no active drive under 85% OR its emptiest active drive passed the soft threshold; the admin page shows per-project capacity cards + banners. **Read-only drives never raise a capacity alert** (email, banner, or nightly re-nag) below the 95% stop threshold: a retired drive can't take new items, so its fill is frozen and there's no action behind the warning — FCAT-BIOCHOCO sat read-only at 84.4% and emailed every night. Its number is still on `/admin/shared-drives`. Likewise, **an active drive between soft and hard (75–85%) is not alerted when its project has another active drive under soft**: routing moves there by itself at 85% (FCAT-BIOCHOCO-4 at 76.6% emailed daily while FCAT-BIOCHOCO-5 sat empty). Hard/stop levels always alert. The thresholds themselves are env-tunable (`SHARED_DRIVE_SOFT_PCT` / `_HARD_PCT` / `_STOP_PCT`), but soft (75%) is the provision-ahead lead time — raising it past hard (85%) means the first warning arrives the same moment routing starts refusing the drive.
- Admin UI: `/admin/shared-drives` (register via two-step name confirmation **+ project selector**, re-assign a drive's project inline, mark read-only/active, archive, reconcile-now). Nightly cron `/api/cron/reconcile-shared-drives` (3:15 AM ET). Runbook: `docs/operations/shared-drive-provisioning-runbook.md`. Bootstrap: `scripts/bootstrap-shared-drives.ts` (assigns each discovered drive to the project it was found under).

## Occupancy modeling (`/ocupacion`)

Warm R worker pool, concurrent-fit/serial-persist, knobs, and fault isolation: see `src/lib/occupancy/CLAUDE.md` (loads automatically when working in that directory).

## BirdNET threshold validation (`/audio/validacion`)

Sampling, blinding, fit eligibility, review permissions, the clip cache, exports and the UI vocabulary: see `src/lib/birdnet-validation/CLAUDE.md`. It loads automatically when you work in that directory. Read it before you change `src/app/audio/validacion/**` or `src/app/api/audio/validation-*`.

## Gotchas

- Drizzle singleton: Use module-level `let db` with lazy init, not `globalThis` pattern
- Proxy (was middleware): Keep header forwarding only, no DB imports
- Next.js 16 renamed `middleware.ts` → `proxy.ts` and uses Node.js runtime
- better-sqlite3 transactions are synchronous — never `db.transaction(async (tx) => ...)`. Same gotcha applies to the audio compression processor (uses sequential `await db.update(...)` calls).
