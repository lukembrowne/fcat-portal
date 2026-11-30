import Link from "next/link";
import { Headphones, Settings2 } from "lucide-react";

import { SortIcon } from "@/components/sort-icon";
import { speciesSlug } from "@/lib/species-slug";
import { priorityRank, rowAction, stageLabel, suggestionCountLabel } from "./labels";
import { ExpertCell } from "./expert-cell";
import { NotesCell } from "./notes-cell";
import { PriorityCell } from "./priority-cell";
import { normalizeSpeciesName } from "./species-import";
import { SpeciesRowActions } from "./species-row-actions";
import { StageTag } from "./stage-tag";
import type { CampaignSummary } from "./actions";

/**
 * `sampled` is deliberately absent. It is 200 for every drawn species and 0 for
 * every undrawn one, so as a sortable column it was a boolean wearing a number
 * — and it cost the width that made the table scroll. The sample size now rides
 * along as the denominator of `progress`.
 *
 * A bookmark carrying `?sortBy=sampled` degrades to the default sort through
 * the `SORTABLE_COLUMNS.includes(...)` guard on the page.
 */
export const SORTABLE_COLUMNS = [
  "priority",
  "expert",
  "species",
  "status",
  "progress",
  "reviewers",
  "precision",
  "threshold",
  "notes",
] as const;

export type SortColumn = (typeof SORTABLE_COLUMNS)[number];
export type SortDirection = "asc" | "desc";

/**
 * The column the table sorts by when the URL says nothing.
 *
 * Priority, not species name. The list runs to dozens of species and the
 * question a reader arrives with is "which one next", not "where is
 * Ramphastos" — that one is answered by the search box. Alphabetical order is
 * still one click away, and a bookmark carrying `?sortBy=species` is unaffected.
 */
export const DEFAULT_SORT_COLUMN: SortColumn = "priority";

export interface CampaignRow extends CampaignSummary {
  displayName: string;
  /** Applied threshold, or null when nothing is applied for this species. */
  appliedThreshold: number | null;
  /** Latest fit's 95% threshold, applied or not. */
  latestThreshold: number | null;
  /**
   * The latest row records "this species needs no filter" rather than a fitted
   * threshold. Its stored value is the score floor, which would otherwise print
   * as a suspiciously round `0.100` in the Umbral column.
   */
  latestIsNoFilter: boolean;
  unusableReason: string | null;
  totalDetections: number;
  /**
   * Clips reviewers attributed to this species while validating another one
   * (one per reviewer). Never part of this species' sample or fit — just a
   * pointer to the "Sugeridos por revisores" section of its page.
   */
  suggestionCount?: number;
}

function precisionOf(row: CampaignRow): number | null {
  return row.reviewed > 0 ? row.correct / row.reviewed : null;
}

export interface CampaignFilter {
  /** Free text matched against the display name and the scientific name. */
  search: string;
  /** A CampaignStatus, "todas", or "activas" (everything but abandoned). */
  status: string;
  /** A CampaignPriority, or "todas". */
  priority: string;
  /** "si" (tagged "Requiere experto"), "no" (untagged), or "todas". */
  expert?: string;
}

/**
 * Narrow rows before sorting.
 *
 * Pure and exported for the same reason `sortCampaignRows` is: the matching
 * rules are the interesting part and they are testable without rendering.
 *
 * Search reuses `normalizeSpeciesName`, so what the table finds and what the
 * picker and bulk importer consider "the same name" cannot diverge — searching
 * "buho" finds "Búho" in all three.
 *
 * Notes are searched too, which is the point of importing them: the field
 * lists mark the doubtful species with a literal "CHECK", so typing it pulls
 * up exactly the ones somebody flagged.
 */
export function filterCampaignRows(
  rows: CampaignRow[],
  filter: CampaignFilter
): CampaignRow[] {
  const q = normalizeSpeciesName(filter.search ?? "");
  const status = filter.status || "activas";
  const priority = filter.priority || "todas";
  const expert = filter.expert || "todas";

  return rows.filter((row) => {
    if (status === "activas") {
      if (row.status === "abandoned") return false;
    } else if (status !== "todas" && row.status !== status) {
      return false;
    }

    // No "activas" equivalent: every species has exactly one of three levels
    // and none of them means "not being worked on", so there is nothing for a
    // default narrowing to hide.
    if (priority !== "todas" && row.priority !== priority) return false;

    // Same shape as priority: a boolean tag has no "not being worked on"
    // value either, so nothing is hidden by default.
    if (expert === "si" && !row.needsExpert) return false;
    if (expert === "no" && row.needsExpert) return false;

    if (!q) return true;
    return (
      normalizeSpeciesName(row.displayName).includes(q) ||
      normalizeSpeciesName(row.species).includes(q) ||
      normalizeSpeciesName(row.notes ?? "").includes(q)
    );
  });
}

/**
 * Sort rows by column.
 *
 * Pure and exported so the ordering is unit-testable without rendering. Nulls
 * always sort last regardless of direction — a species with no threshold yet is
 * not "smallest", it is absent, and burying it under real values in both
 * directions is what a reader expects.
 */
export function sortCampaignRows(
  rows: CampaignRow[],
  column: SortColumn,
  dir: SortDirection
): CampaignRow[] {
  const sign = dir === "asc" ? 1 : -1;

  const value = (row: CampaignRow): string | number | null => {
    switch (column) {
      case "priority":
        // The RANK, never the label: "Alta" < "Baja" < "Media" as strings puts
        // the middle level at the bottom of the list.
        return priorityRank(row.priority);
      case "expert":
        // Tagged first on ascending — the reader sorting by this column is
        // looking for the species that need someone else's ears.
        return row.needsExpert ? 0 : 1;
      case "species":
        return row.displayName.toLowerCase();
      case "status":
        return stageLabel(row.status);
      case "progress":
        // By what has been reviewed, not by the fraction: the denominators are
        // all 200, and a species with 3 of 200 sorts below one with 180 of 200
        // either way — but ordering by count keeps an undrawn species at the
        // bottom instead of at 0/0.
        return row.reviewed;
      case "reviewers":
        return row.reviewerCount;
      case "precision":
        return precisionOf(row);
      case "threshold":
        return row.appliedThreshold ?? row.latestThreshold;
      case "notes":
        // Null, not "", so a species with no note sorts last in BOTH
        // directions rather than heading the ascending list — the reader
        // sorting by this column is looking for the ones that have notes.
        return row.notes?.toLowerCase() || null;
    }
  };

  /**
   * Stable tiebreaker, so equal values cannot interleave between renders.
   *
   * Alphabetical BEFORE id when sorting by priority, because that column has
   * only three distinct values across the whole list: the tiebreaker is what a
   * reader actually sees doing the ordering, and creation order inside a band
   * of twenty species looks like no order at all. Deliberately not inverted by
   * `sign` — names read A-Z inside each band whichever way the bands run.
   */
  const tiebreak = (a: CampaignRow, b: CampaignRow): number => {
    if (column === "priority" || column === "expert") {
      const na = a.displayName.toLowerCase();
      const nb = b.displayName.toLowerCase();
      if (na < nb) return -1;
      if (na > nb) return 1;
    }
    return a.id - b.id;
  };

  return [...rows].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va === null && vb === null) return tiebreak(a, b);
    if (va === null) return 1;
    if (vb === null) return -1;
    if (va < vb) return -sign;
    if (va > vb) return sign;
    return tiebreak(a, b);
  });
}

function SortableHeader({
  column,
  label,
  currentSort,
  currentDir,
  align,
  filter,
  first,
  gutter,
}: {
  column: SortColumn;
  label: string;
  currentSort: SortColumn;
  currentDir: SortDirection;
  align?: "right";
  filter: CampaignFilter;
  /** Leftmost column: no indent, since there is nothing to its left to clear. */
  first?: boolean;
  /** Wider indent, where a right-aligned neighbour would otherwise touch. */
  gutter?: boolean;
}) {
  const isActive = currentSort === column;
  const nextDir = isActive && currentDir === "asc" ? "desc" : "asc";
  const query = new URLSearchParams({ sortBy: column, sortDir: nextDir });
  // Carried through, or clicking a header would silently clear the filter the
  // reader is looking at.
  if (filter.search) query.set("search", filter.search);
  if (filter.status && filter.status !== "activas") query.set("status", filter.status);
  if (filter.priority && filter.priority !== "todas") {
    query.set("priority", filter.priority);
  }
  if (filter.expert && filter.expert !== "todas") query.set("experto", filter.expert);

  // Every header but the first is indented, and none of them wrap. With nine
  // columns the table sits at its natural width, so the browser has no slack
  // left to distribute: without the padding "Revisadas" and "Revisores" touch,
  // and without the nowrap "Umbral 95%" breaks across two lines and runs into
  // the header beside it.
  return (
    <th
      className={`whitespace-nowrap py-1.5 ${first ? "" : gutter ? "pl-6" : "pl-2"} ${
        align === "right" ? "text-right" : "text-left"
      }`}
    >
      <Link
        href={`/audio/validacion?${query.toString()}`}
        className={`inline-flex items-center gap-1 transition-colors hover:text-foreground ${
          align === "right" ? "flex-row-reverse" : ""
        }`}
      >
        {label}
        <SortIcon direction={isActive ? currentDir : false} />
      </Link>
    </th>
  );
}

export function CampaignTable({
  rows,
  sortBy,
  sortDir,
  filter,
  totalRows,
  canEdit,
}: {
  rows: CampaignRow[];
  sortBy: SortColumn;
  sortDir: SortDirection;
  filter: CampaignFilter;
  /** Rows before filtering, so an empty table can say why it is empty. */
  totalRows: number;
  /**
   * Editor or above on `grabaciones`. Gates the priority cell and the row
   * actions — `updateCampaignPriority` enforces the same permission itself.
   * NOT the notes cell: notes are viewer-editable (see `updateCampaignNotes`),
   * and every reader of this page is at least a viewer.
   */
  canEdit: boolean;
}) {
  if (rows.length === 0) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        {totalRows === 0
          ? "Todavía no se está validando ninguna especie."
          : "Ninguna especie coincide con el filtro."}
      </p>
    );
  }

  return (
    <table className="w-full min-w-[63rem] text-sm">
      <thead>
        <tr className="border-b text-xs text-muted-foreground">
          {/* First column, and the default sort. It answers "which species
              next", which is the question a reader arrives with; the species
              name answers "where is this one", which the search box does
              better. */}
          <SortableHeader column="priority" label="Prioridad" currentSort={sortBy} currentDir={sortDir} filter={filter} first />
          {/* Beside priority, not merged into it: urgency and "who can judge
              this" are independent, and a species can be both. */}
          <SortableHeader column="expert" label="Experto" currentSort={sortBy} currentDir={sortDir} filter={filter} />
          <SortableHeader column="species" label="Especie" currentSort={sortBy} currentDir={sortDir} filter={filter} />
          <SortableHeader column="status" label="Estado" currentSort={sortBy} currentDir={sortDir} filter={filter} />
          <SortableHeader column="progress" label="Revisadas" currentSort={sortBy} currentDir={sortDir} align="right" filter={filter} />
          <SortableHeader column="reviewers" label="Revisores" currentSort={sortBy} currentDir={sortDir} align="right" filter={filter} />
          <SortableHeader column="precision" label="Correctas" currentSort={sortBy} currentDir={sortDir} align="right" filter={filter} />
          <SortableHeader column="threshold" label="Umbral 95%" currentSort={sortBy} currentDir={sortDir} align="right" filter={filter} />
          {/* Last before the actions, so the numeric block stays contiguous:
              a free-text column between the counts pushes them apart and
              costs more to read than the notes gain.

              A wider gutter than every other column, because it is the one
              boundary between a right-aligned number and left-aligned prose:
              at pl-2 an em-dash in Umbral 95% sits flush against the first
              word of the note and the two read as one cell. */}
          <SortableHeader column="notes" label="Notas" currentSort={sortBy} currentDir={sortDir} filter={filter} gutter />
          {/* Not sortable — it holds an action, not an orderable value. */}
          <th className="whitespace-nowrap py-1.5 pl-2 text-right">Acción</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const precision = precisionOf(row);
          const action = rowAction(row.sampled, canEdit);
          return (
            <tr key={row.id} className="border-b last:border-0 hover:bg-muted/50">
              {/* Editable in place, for the same reason the notes are: the
                  reader who decides a species should jump the queue is looking
                  at the list, not at that species' page. */}
              <td className="py-1.5">
                <PriorityCell
                  campaignId={row.id}
                  displayName={row.displayName}
                  priority={row.priority}
                  canEdit={canEdit}
                />
              </td>
              <td className="py-1.5 pl-2">
                <ExpertCell
                  campaignId={row.id}
                  displayName={row.displayName}
                  needsExpert={row.needsExpert}
                  canEdit={canEdit}
                />
              </td>
              <td className="py-1.5 pl-2">
                <Link
                  href={`/audio/validacion/${speciesSlug(row.species)}`}
                  title="Progreso, umbral y ajustes de esta especie"
                  className="hover:underline"
                >
                  {row.displayName}
                </Link>
                <div className="text-[11px] text-muted-foreground">
                  <span className="italic">{row.species}</span>
                  {/* On the scientific-name line rather than a line of its own: a
                      third line in this cell would stretch every row. */}
                  {row.suggestionCount ? (
                    <Link
                      href={`/audio/validacion/${speciesSlug(row.species)}#sugeridos`}
                      title="Clips que los revisores atribuyeron a esta especie al validar otra. No entran en su muestra ni en su ajuste."
                      className="ml-1.5 inline-block whitespace-nowrap rounded-full border border-zinc-300 px-1.5 text-[10px] leading-4 text-zinc-600 hover:bg-muted"
                    >
                      {suggestionCountLabel(row.suggestionCount)}
                    </Link>
                  ) : null}
                </div>
              </td>
              {/* The pill only. Both reasons are full sentences and rendering
                  either one inline is what made this column wider than the
                  species names — they live on the pill's tooltip and, at
                  length, on the species page. */}
              <td className="py-1.5 pl-2">
                <StageTag
                  status={row.status}
                  title={row.abandonedReason ?? row.unusableReason ?? undefined}
                />
              </td>
              <td className="py-1.5 pl-2 text-right tabular-nums">
                {row.sampled > 0 ? (
                  <>
                    {row.reviewed}
                    <span className="text-muted-foreground"> / {row.sampled}</span>
                    {row.uncertain > 0 ? (
                      <span className="text-[11px] text-muted-foreground">
                        {" "}
                        ({row.uncertain} inc.)
                      </span>
                    ) : null}
                  </>
                ) : (
                  "—"
                )}
              </td>
              <td className="py-1.5 pl-2 text-right tabular-nums">
                {row.reviewerCount > 0 ? row.reviewerCount : "—"}
                {row.reviewerCount > 1 && !row.primaryReviewerEmail ? (
                  <span
                    className="ml-1 text-[11px] text-amber-700"
                    title="Varios revisores sin revisor principal: el modelo no puede ajustarse"
                  >
                    ⚠
                  </span>
                ) : null}
              </td>
              <td className="py-1.5 pl-2 text-right tabular-nums">
                {precision != null ? `${Math.round(precision * 100)}%` : "—"}
              </td>
              <td className="py-1.5 pl-2 text-right tabular-nums">
                {row.latestIsNoFilter ? (
                  <span
                    className={
                      row.appliedThreshold != null
                        ? "font-medium text-emerald-700"
                        : "text-muted-foreground"
                    }
                  >
                    Sin filtro
                  </span>
                ) : row.appliedThreshold != null ? (
                  <span className="font-medium text-emerald-700">
                    {row.appliedThreshold.toFixed(3)}
                  </span>
                ) : row.latestThreshold != null ? (
                  <span className="text-muted-foreground">
                    {row.latestThreshold.toFixed(3)}
                  </span>
                ) : (
                  "—"
                )}
              </td>
              {/* One line, capped, full text on hover, editable in place —
                  notes-cell.tsx carries the reasoning for each of those. The
                  width cap is what keeps it to one line; the filter box
                  searches the note, and the species page shows it in full. */}
              <td className="max-w-[16rem] py-1.5 pl-6">
                <NotesCell
                  campaignId={row.id}
                  displayName={row.displayName}
                  notes={row.notes}
                  canEdit
                />
              </td>
              <td className="py-1.5 text-right">
                <span className="inline-flex items-center justify-end gap-1">
                  {/* Real links, not onClick handlers — right-click,
                      middle-click and keyboard activation all have to work.

                      One destination per control. A "Detalle" button used to
                      sit here too, pointing at exactly where the species name
                      already goes; two controls for one destination read as
                      redundancy, which is worse than the ambiguity it was
                      added to fix. The name carries a title instead. */}
                  <Link
                    href={`/audio/validacion/${speciesSlug(row.species)}${action.suffix}`}
                    title={action.title}
                    className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-muted"
                  >
                    {action.icon === "headphones" ? (
                      <Headphones className="h-3 w-3" />
                    ) : (
                      <Settings2 className="h-3 w-3" />
                    )}
                    {action.label}
                  </Link>
                  <SpeciesRowActions
                    campaignId={row.id}
                    species={row.species}
                    displayName={row.displayName}
                    status={row.status}
                    reviewerCount={row.reviewerCount}
                    canEdit={canEdit}
                  />
                </span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
