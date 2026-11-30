"use client";

/**
 * "Mis respuestas": every clip the caller has answered on this species, with
 * their own answer, species correction and note, and a link that opens that
 * clip in the review view to change any of them.
 *
 * Only the caller's own rows ever reach this table (`getMyRecentReviews`
 * filters by reviewer in SQL), and no BirdNET score is in a row — the same
 * blinding the review page keeps.
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { Pencil } from "lucide-react";

import { SortIcon } from "@/components/sort-icon";

import { ClipPlayer } from "./clip-player";

export interface MyAnswerRow {
  sampleId: number;
  outcome: "correct" | "incorrect" | "uncertain";
  correctedSpecies: string | null;
  note: string | null;
  siteName: string | null;
  recordedAt: string | null;
  /** ISO time the caller last set this answer. */
  reviewedAt: string;
}

export type MyAnswerSortKey =
  | "outcome"
  | "correctedSpecies"
  | "note"
  | "site"
  | "recordedAt"
  | "reviewedAt";
type SortDir = "asc" | "desc";

const OUTCOME_LABEL: Record<MyAnswerRow["outcome"], string> = {
  correct: "correcta",
  incorrect: "incorrecta",
  uncertain: "no sé",
};

const OUTCOME_CLASS: Record<MyAnswerRow["outcome"], string> = {
  correct: "bg-emerald-100 text-emerald-900",
  incorrect: "bg-red-100 text-red-900",
  uncertain: "bg-amber-100 text-amber-900",
};

/**
 * Pure sort, testable without rendering. Missing values sort last in both
 * directions; ties break on the sample id so equal rows never reshuffle.
 */
export function sortMyAnswers(
  rows: MyAnswerRow[],
  key: MyAnswerSortKey,
  dir: SortDir
): MyAnswerRow[] {
  const sign = dir === "asc" ? 1 : -1;
  const value = (row: MyAnswerRow): string | null => {
    switch (key) {
      case "outcome":
        return row.outcome;
      case "correctedSpecies":
        return row.correctedSpecies;
      case "note":
        return row.note ? row.note.toLowerCase() : null;
      case "site":
        return row.siteName;
      case "recordedAt":
        return row.recordedAt;
      case "reviewedAt":
        return row.reviewedAt;
    }
  };
  return [...rows].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va === null && vb !== null) return 1;
    if (vb === null && va !== null) return -1;
    if (va !== null && vb !== null) {
      const cmp = va.localeCompare(vb);
      if (cmp !== 0) return cmp * sign;
    }
    return a.sampleId - b.sampleId;
  });
}

/** Case- and accent-insensitive match on note, site and corrected species. */
export function filterMyAnswers(rows: MyAnswerRow[], query: string): MyAnswerRow[] {
  const fold = (s: string) =>
    s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const q = fold(query.trim());
  if (!q) return rows;
  return rows.filter((r) =>
    [r.note, r.siteName, r.correctedSpecies].some((v) => v != null && fold(v).includes(q))
  );
}

function formatReviewedAt(iso: string): string {
  // Ecuador wall clock, so it reads the same on the server and every laptop.
  return new Date(iso).toLocaleString("es-EC", {
    timeZone: "America/Guayaquil",
    dateStyle: "short",
    timeStyle: "short",
  });
}

export function MyAnswersTable({
  rows,
  reviewHref,
}: {
  rows: MyAnswerRow[];
  /** Base review URL, or null when the species can no longer be reviewed. */
  reviewHref: string | null;
}) {
  // Most recent first: the answer someone wants to fix is usually one they
  // just gave.
  const [sortKey, setSortKey] = useState<MyAnswerSortKey>("reviewedAt");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [query, setQuery] = useState("");
  const [outcome, setOutcome] = useState<MyAnswerRow["outcome"] | "all">("all");
  const [openId, setOpenId] = useState<number | null>(null);

  const shown = useMemo(() => {
    const byOutcome = outcome === "all" ? rows : rows.filter((r) => r.outcome === outcome);
    return sortMyAnswers(filterMyAnswers(byOutcome, query), sortKey, sortDir);
  }, [rows, query, outcome, sortKey, sortDir]);

  const toggle = (key: MyAnswerSortKey) => {
    if (key === sortKey) {
      setSortDir(sortDir === "asc" ? "desc" : "asc");
    } else {
      setSortKey(key);
      setSortDir(key === "reviewedAt" || key === "recordedAt" ? "desc" : "asc");
    }
  };

  const header = (key: MyAnswerSortKey, label: string) => (
    <th className="whitespace-nowrap px-2 py-1.5 text-left font-medium">
      <button
        type="button"
        onClick={() => toggle(key)}
        className="inline-flex items-center gap-1 hover:text-foreground"
      >
        {label}
        <SortIcon direction={sortKey === key ? sortDir : false} />
      </button>
    </th>
  );

  const counts = {
    correct: rows.filter((r) => r.outcome === "correct").length,
    incorrect: rows.filter((r) => r.outcome === "incorrect").length,
    uncertain: rows.filter((r) => r.outcome === "uncertain").length,
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filtrar por nota, sitio o especie"
          className="w-full max-w-xs rounded-md border bg-background px-2 py-1 text-sm"
        />
        <select
          value={outcome}
          onChange={(e) => setOutcome(e.target.value as MyAnswerRow["outcome"] | "all")}
          className="rounded-md border bg-background px-2 py-1 text-sm"
          aria-label="Filtrar por respuesta"
        >
          <option value="all">Todas las respuestas ({rows.length})</option>
          <option value="correct">Correctas ({counts.correct})</option>
          <option value="incorrect">Incorrectas ({counts.incorrect})</option>
          <option value="uncertain">No sé ({counts.uncertain})</option>
        </select>
      </div>
      <div className="max-h-[28rem] overflow-auto rounded-md border">
        <table className="w-full min-w-[48rem] text-sm">
          <thead className="sticky top-0 border-b bg-muted text-[11px] text-muted-foreground">
            <tr>
              {/* Actions lead: the table scrolls sideways inside a 4xl page,
                  and "Cambiar" is the reason the table exists. */}
              {reviewHref ? <th className="px-2 py-1.5" /> : null}
              <th className="px-2 py-1.5 text-left font-medium">Escuchar</th>
              {header("outcome", "Mi respuesta")}
              {header("correctedSpecies", "Especie real")}
              {header("note", "Nota")}
              {header("site", "Sitio")}
              {header("recordedAt", "Grabación")}
              {header("reviewedAt", "Respondida")}
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-2 py-3 text-sm text-muted-foreground">
                  Ninguna respuesta coincide con el filtro.
                </td>
              </tr>
            ) : (
              shown.map((row) => (
                <tr key={row.sampleId} className="border-b align-top last:border-0">
                  {reviewHref ? (
                    <td className="px-2 py-2 ">
                      <Link
                        href={`${reviewHref}?clip=${row.sampleId}`}
                        className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-1 text-xs hover:bg-muted"
                        title="Abrir este clip en la revisión para cambiar la respuesta o la nota"
                      >
                        <Pencil className="h-3 w-3" />
                        Cambiar
                      </Link>
                    </td>
                  ) : null}
                  <td className="px-2 py-2">
                    <ClipPlayer
                      sampleId={row.sampleId}
                      open={openId === row.sampleId}
                      onOpen={() => setOpenId(row.sampleId)}
                    />
                  </td>
                  <td className="px-2 py-2">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[11px] ${OUTCOME_CLASS[row.outcome]}`}
                    >
                      {OUTCOME_LABEL[row.outcome]}
                    </span>
                  </td>
                  <td className="px-2 py-2 italic">
                    {row.correctedSpecies ?? (
                      <span className="not-italic text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-2 py-2">
                    {/* Width on an inner block: a table cell ignores min-width
                        under auto layout and collapses to one word per line. */}
                    <div className="w-[10rem] whitespace-pre-wrap break-words">
                      {row.note ?? <span className="text-muted-foreground">—</span>}
                    </div>
                  </td>
                  <td className="min-w-[7rem] px-2 py-2">
                    {row.siteName ?? (
                      <span className="italic text-muted-foreground">Sitio sin nombre</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 tabular-nums">
                    {row.recordedAt ?? "—"}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 tabular-nums text-muted-foreground">
                    {formatReviewedAt(row.reviewedAt)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
