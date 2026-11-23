/**
 * CSV of every BirdNET detection of one species, validated and unvalidated.
 *
 * Usage:
 *   GET /api/audio/species-export?slug=<species-slug>[&project=<id>][&conf=<t>]
 *
 * `project` and `conf` mirror the "Explorar por especie" page's own filters:
 * `project` narrows the rows, `conf` only sets the global threshold behind the
 * `passes_threshold` column — nothing is dropped for its score. Column
 * semantics live in `src/lib/audio-species-export.ts`. Viewer-gated and scoped
 * to the caller's camera-trap projects, like the page.
 */

import { NextRequest, NextResponse } from "next/server";

import { requirePermission } from "@/lib/auth";
import { getUserCameraTrapProjects } from "@/lib/camera-trap-auth";
import { parseThresholdParam } from "@/lib/audio-confidence";
import {
  collectSpeciesExportIds,
  loadValidationTallies,
  speciesExportStream,
} from "@/lib/audio-species-export";
import { loadActiveSpeciesThresholds } from "@/lib/birdnet-validation/threshold-map";
import { speciesNamesFor } from "@/lib/birdnet-validation/query-helpers";
import { loadSiteHabitatMap } from "@/lib/habitat-lookup";
import { parseProjectId } from "@/lib/species-search-params";
import { resolveSpeciesFromSlug } from "@/lib/species-slug-server";
import { speciesSlug } from "@/lib/species-slug";
import { recordEvent } from "@/lib/system-events";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const user = await requirePermission("grabaciones", "viewer");

  const params = new URL(request.url).searchParams;
  const slug = params.get("slug")?.trim();
  if (!slug) {
    return NextResponse.json({ error: "Falta el parámetro slug" }, { status: 400 });
  }
  const target = await resolveSpeciesFromSlug(slug);
  if (!target) {
    return NextResponse.json({ error: "Especie no encontrada" }, { status: 404 });
  }

  const ctProjects = await getUserCameraTrapProjects(user);
  // Rejects a project outside the caller's scope (returns null = all of theirs).
  const projectId = parseProjectId(params.get("project") ?? undefined, ctProjects);
  const globalThreshold = parseThresholdParam(params.get("conf"));

  const species = target.scientificName;
  const ids = collectSpeciesExportIds({ species, ctProjects, projectId });
  const [speciesThresholds, habitatMap, names] = await Promise.all([
    loadActiveSpeciesThresholds(),
    loadSiteHabitatMap(),
    speciesNamesFor([species]),
  ]);

  await recordEvent({
    eventType: "audio_species_export",
    source: "audio",
    severity: "info",
    actorEmail: user.email,
    projectId: "grabaciones",
    targetType: "species",
    targetId: species,
    summary: `Exportación CSV de todas las detecciones de ${species} (${ids.length} filas)`,
    details: { rows: ids.length, ctProjectId: projectId, globalThreshold },
  });

  const stream = speciesExportStream(ids, {
    species,
    commonName: names.get(species)?.commonName ?? null,
    spanishName: names.get(species)?.spanishName ?? null,
    globalThreshold,
    speciesThresholds,
    habitatMap,
    validation: loadValidationTallies(species),
  });

  const today = new Date().toISOString().slice(0, 10);
  const filename = `birdnet_detecciones_${speciesSlug(species)}_${today}.csv`;

  return new NextResponse(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
