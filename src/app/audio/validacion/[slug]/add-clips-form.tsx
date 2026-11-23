"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus } from "lucide-react";

import { drawAdditionalSample, getTopUpOptions } from "@/app/audio/validacion/actions";
import { MAX_ADDITIONAL_DRAW, planAdditionalDraw } from "@/lib/birdnet-validation/binning";
import { binEdges } from "@/lib/birdnet-validation/types";
import type { TopUpOptions } from "@/lib/birdnet-validation/sample-core";

const DEFAULT_COUNT = 100;

const fmt = (n: number) => n.toLocaleString("es-EC");
const ALL_BINS = "all";

/**
 * "Añadir clips": top up a species' sample, across every score band or from
 * one band the editor picks. Editor-only; the page renders it only for one.
 *
 * Availability per band costs a GROUP BY over the species, so it is fetched
 * when the form opens rather than on every render of the page.
 */
export function AddClipsForm({
  campaignId,
  pastReview,
}: {
  campaignId: number;
  /** Fitted / unusable / applied: adding clips sends it back to review. */
  pastReview: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<TopUpOptions | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [pending, startTransition] = useTransition();
  const [count, setCount] = useState(String(DEFAULT_COUNT));
  const [band, setBand] = useState<string>(ALL_BINS);
  const [message, setMessage] = useState<{ tone: "ok" | "err"; text: string } | null>(
    null
  );

  const openForm = () => {
    setOpen(true);
    setMessage(null);
    setLoading(true);
    void getTopUpOptions(campaignId)
      .then((result) => {
        if (result.success) setOptions(result.data);
        else setMessage({ tone: "err", text: result.error });
      })
      .catch(() => setMessage({ tone: "err", text: "Error inesperado" }))
      .finally(() => setLoading(false));
  };

  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={openForm}
          className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
        >
          <Plus className="h-3.5 w-3.5" />
          Añadir clips
        </button>
        {message?.tone === "ok" ? (
          <p className="text-xs text-emerald-700">{message.text}</p>
        ) : null}
      </div>
    );
  }

  const parsedCount = Number(count);
  const countValid =
    Number.isInteger(parsedCount) && parsedCount >= 1 && parsedCount <= MAX_ADDITIONAL_DRAW;
  const binIndex = band === ALL_BINS ? null : Number(band);
  const edges = options ? binEdges(options.binCount) : [];
  const totalRemaining = options ? options.remaining.reduce((a, b) => a + b, 0) : 0;
  const willAdd =
    options && countValid
      ? planAdditionalDraw(options.remaining, parsedCount, binIndex).reduce((a, b) => a + b, 0)
      : 0;
  const busy = submitting || pending;

  const submit = () => {
    if (!countValid || willAdd === 0) return;
    setSubmitting(true);
    setMessage(null);
    void drawAdditionalSample(campaignId, parsedCount, binIndex)
      .then((result) => {
        if (!result.success) {
          setMessage({ tone: "err", text: result.error });
          return;
        }
        setMessage({
          tone: "ok",
          text: `${result.data.inserted} clips añadidos al final de la cola de revisión.`,
        });
        setOptions(null);
        setOpen(false);
        startTransition(() => router.refresh());
      })
      .catch(() => setMessage({ tone: "err", text: "Error inesperado" }))
      .finally(() => setSubmitting(false));
  };

  return (
    <div className="space-y-3 rounded-lg border bg-muted/30 p-3">
      <div className="text-sm font-medium">Añadir clips a la muestra</div>

      {loading ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Contando detecciones disponibles…
        </p>
      ) : options ? (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <label className="space-y-1 text-xs">
              <span className="block text-muted-foreground">Cantidad</span>
              <input
                type="number"
                min={1}
                max={MAX_ADDITIONAL_DRAW}
                step={1}
                value={count}
                onChange={(e) => setCount(e.target.value)}
                className="w-24 rounded-md border bg-background px-2 py-1 text-sm tabular-nums"
              />
            </label>
            <label className="min-w-0 flex-1 space-y-1 text-xs">
              <span className="block text-muted-foreground">Banda de puntuación</span>
              <select
                value={band}
                onChange={(e) => setBand(e.target.value)}
                className="w-full max-w-xs rounded-md border bg-background px-2 py-1 text-sm tabular-nums"
              >
                <option value={ALL_BINS}>
                  Todas las bandas · quedan {fmt(totalRemaining)}
                </option>
                {edges.map((edge, i) => (
                  <option key={i} value={String(i)} disabled={options.remaining[i] === 0}>
                    {edge.lo.toFixed(1)}–{edge.hi.toFixed(1)} · quedan {fmt(options.remaining[i])}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <p className="text-xs text-muted-foreground">
            {!countValid
              ? `Indique un número entre 1 y ${MAX_ADDITIONAL_DRAW}.`
              : willAdd === 0
                ? "No quedan detecciones sin muestrear aquí."
                : willAdd < parsedCount
                  ? `Sólo quedan ${willAdd}: se añadirán todas.`
                  : binIndex === null
                    ? `Se añadirán ${willAdd} clips, repartidos entre bandas y sitios.`
                    : `Se añadirán ${willAdd} clips de esta banda, repartidos entre sitios.`}{" "}
            Todos los revisores los verán al final de su cola.
            {pastReview
              ? " La especie vuelve a «En revisión»; el umbral aplicado, si lo hay, sigue activo hasta que se ajuste y aplique de nuevo."
              : null}
          </p>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={submit}
              disabled={busy || !countValid || willAdd === 0}
              className="inline-flex items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-sm text-background hover:opacity-90 disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              Añadir {willAdd > 0 ? willAdd : ""} clips
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setMessage(null);
              }}
              disabled={busy}
              className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
            >
              Cancelar
            </button>
          </div>
        </>
      ) : null}

      {message ? (
        <p className={`text-xs ${message.tone === "ok" ? "text-emerald-700" : "text-rose-700"}`}>
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
