import { notFound } from "next/navigation";
import { cookies } from "next/headers";
import Link from "next/link";
import { and, eq, isNull } from "drizzle-orm";

import { db } from "@/db";
import { birdnetValidationCampaigns } from "@/db/schema";
import { requirePermission } from "@/lib/auth";
import { MY_ANSWERS_LIMIT } from "@/lib/birdnet-validation/types";
import { resolveSpeciesFromSlug } from "@/lib/species-slug-server";
import {
  getCampaignProgress,
  getMyRecentReviews,
  getReviewQueue,
  getReviewerProgress,
} from "@/app/audio/validacion/actions";
import {
  NAME_LANG_COOKIE,
  parseNameLang,
  resolveDisplayName,
} from "@/app/audio/validacion/name-language";
import { batchKey } from "./review-progress";
import { ReviewClient, type ReviewItem, type ReviewedItem } from "./review-client";

export const metadata = {
  title: "Revisión de detecciones",
};

/**
 * Queue page size. Large enough that a reviewer rarely reloads mid-session,
 * small enough that the initial payload stays light.
 */
const QUEUE_SIZE = 50;


export default async function ReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  /** `?clip=<sampleId>` opens on that answered clip ("Mis respuestas"). */
  searchParams: Promise<{ clip?: string }>;
}) {
  // Viewer: reviewing is the one thing in this module a non-editor may do.
  // See `recordReview` for why. `canEdit` below still decides whether this
  // reviewer is offered the actions that END a species.
  const user = await requirePermission("grabaciones", "viewer");
  const { slug } = await params;
  const { clip } = await searchParams;

  const target = await resolveSpeciesFromSlug(slug);
  if (!target) notFound();

  const [campaign] = await db
    .select()
    .from(birdnetValidationCampaigns)
    .where(
      and(
        eq(birdnetValidationCampaigns.species, target.scientificName),
        isNull(birdnetValidationCampaigns.abandonedReason)
      )
    );

  if (!campaign) {
    return (
      <div className="p-6">
        <p className="text-sm text-muted-foreground">
          No se está validando {target.scientificName} en este momento.
        </p>
        <Link href="/audio/validacion" className="text-sm text-sky-700 hover:underline">
          Volver a validación
        </Link>
      </div>
    );
  }

  const [queueResult, historyResult, progressResult, reviewersResult] = await Promise.all([
    getReviewQueue(campaign.id, QUEUE_SIZE),
    getMyRecentReviews(campaign.id, MY_ANSWERS_LIMIT),
    getCampaignProgress(campaign.id),
    getReviewerProgress(campaign.id),
  ]);

  if (!queueResult.success) {
    return <div className="p-6 text-sm text-rose-700">{queueResult.error}</div>;
  }

  const toItem = (row: (typeof queueResult.data)[number]): ReviewItem => ({
    sampleId: row.sampleId,
    confidence: row.confidence,
    binIndex: row.binIndex,
    siteName: row.siteName,
    habitat: row.habitat,
    bandLeftPct: row.bandLeftPct,
    bandRightPct: row.bandRightPct,
    clipStartSeconds: row.clipStartSeconds,
    detectionStartSeconds: row.detectionStartSeconds,
    detectionEndSeconds: row.detectionEndSeconds,
    recordedAt: row.recordedAt,
    filename: row.filename,
  });
  const items: ReviewItem[] = queueResult.data.map(toItem);
  // Losing ← is not worth failing the page over: without it the reviewer
  // still has every unanswered clip.
  const history: ReviewedItem[] = historyResult.success
    ? historyResult.data.map((row) => ({
        ...toItem(row),
        outcome: row.outcome,
        correctedSpecies: row.correctedSpecies,
        note: row.note,
      }))
    : [];
  // Open on the requested earlier answer when it is one of the caller's own;
  // anything else (unknown id, a colleague's clip) falls back to the first
  // unanswered clip, as without the parameter.
  const requested = clip && /^\d+$/.test(clip) ? Number(clip) : null;
  const startIndex = requested == null ? -1 : history.findIndex((h) => h.sampleId === requested);

  const progress = progressResult.success ? progressResult.data : null;

  // The reviewer's OWN completed count, not the campaign's. Under full overlap
  // the denominator is shared but the numerator is personal, and showing the
  // primary reviewer's progress here would both mislead and leak how far
  // someone else has gotten.
  const mine = reviewersResult.success
    ? reviewersResult.data.find((r) => r.email === user.email)
    : undefined;

  const nameLang = parseNameLang((await cookies()).get(NAME_LANG_COOKIE)?.value);

  const canEdit =
    user.globalRole === "super_admin" ||
    user.permissions.some(
      (p) => p.projectId === "grabaciones" && (p.role === "editor" || p.role === "admin")
    );

  return (
    /*
      Wider than the rest of the module (which is max-w-4xl) because this page
      is one big picture and three buttons. Every extra pixel of width is extra
      TIME RESOLUTION in the spectrogram — the axis a reviewer is actually
      reading to tell one call from another — so the usual comfortable reading
      measure is the wrong constraint here.
    */
    <div className="mx-auto max-w-7xl p-4">
      {/*
        Keyed on the batch, so a new batch REMOUNTS the client rather than
        layering fresh server props over stale client state. That is what makes
        "Cargar siguientes" work at all — see `batchKey` for the two bugs.
      */}
      <ReviewClient
        key={batchKey(items)}
        species={target.scientificName}
        displayName={resolveDisplayName(target, nameLang)}
        nameLang={nameLang}
        slug={slug}
        items={items}
        history={history}
        startIndex={startIndex >= 0 ? startIndex : history.length}
        reviewerEmail={user.email}
        reviewedCount={mine?.reviewed ?? 0}
        uncertainCount={mine?.uncertain ?? 0}
        targetSampleSize={progress?.sampled ?? campaign.targetSampleSize}
        campaignId={campaign.id}
        canEdit={canEdit}
      />
    </div>
  );
}
