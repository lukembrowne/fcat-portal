/**
 * "Mis respuestas": the caller's own answers on this species, each one a link
 * back into the review view to change it. Without this a reviewer could only
 * reach earlier answers by pressing ← clip by clip.
 *
 * Server Component: maps the action's rows down to what the table renders, so
 * the BirdNET score and bin the review payload carries never reach this client.
 */

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { MyReviewedClip } from "@/app/audio/validacion/actions";

import { MyAnswersTable, type MyAnswerRow } from "./my-answers-table";

export function MyAnswersSection({
  answers,
  reviewHref,
  error,
}: {
  answers: MyReviewedClip[];
  /** Null when the species is discarded and answers can no longer change. */
  reviewHref: string | null;
  error?: string | null;
}) {
  // A reader who has not reviewed this species has nothing to revise.
  if (!error && answers.length === 0) return null;

  const rows: MyAnswerRow[] = answers.map((a) => ({
    sampleId: a.sampleId,
    outcome: a.outcome,
    correctedSpecies: a.correctedSpecies,
    note: a.note,
    siteName: a.siteName,
    recordedAt: a.recordedAt,
    reviewedAt: a.reviewedAt,
  }));

  return (
    <Card id="mis-respuestas" className="scroll-mt-4">
      <CardHeader>
        <CardTitle>Mis respuestas</CardTitle>
        <p className="text-sm text-muted-foreground">
          Sólo tus respuestas. {reviewHref
            ? "«Cambiar» abre el clip en la revisión: puedes cambiar la respuesta, la especie o la nota, y ← / → recorren tus demás respuestas."
            : "Esta especie fue descartada, así que las respuestas ya no se pueden cambiar."}
        </p>
      </CardHeader>
      <CardContent>
        {error ? (
          <p className="rounded border border-rose-300 bg-rose-50 p-2 text-sm text-rose-900">
            {error}
          </p>
        ) : (
          <MyAnswersTable rows={rows} reviewHref={reviewHref} />
        )}
      </CardContent>
    </Card>
  );
}
