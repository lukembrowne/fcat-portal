#!/usr/bin/env node
/**
 * Render a biochoco-anomaly-scan snapshot as a self-contained HTML report,
 * in Spanish and English with a switch between them, with clickable links to
 * each deployment and example image.
 *
 *   node scripts/render-anomaly-report.mjs <snapshot.json> \
 *     [--annotations notes.json] [--previous prev-snapshot.json] \
 *     [--base https://portal.fcat-ecuador.org] [--out report.html]
 *
 * annotations.json (written by Claude in the skill's judgment step):
 *   { "summary": ["frase 1", "frase 2"],
 *     "notes": { "POT-012_V1": "Texto que explica/prioriza este caso" },
 *     "en": { "summary": ["sentence 1"], "notes": { "POT-012_V1": "…" } } }
 *   `en` mirrors summary/notes/audioNotes/readinessNotes; anything missing
 *   there falls back to the Spanish.
 *
 * The output has no <!doctype>/<html> wrapper: it is published as a claude.ai
 * Artifact, which supplies the document skeleton.
 *
 * Runs on the host — it reads JSON only, never the database.
 */

import { readFileSync, writeFileSync } from "node:fs";

/**
 * Every fixed string, per language. Finding text comes from the scanner
 * (`title`/`detail`/`action` in Spanish, `en.{title,detail,action}` in
 * English; snapshots older than 2026-12 have no `en` and fall back to Spanish).
 */
const STRINGS = {
  es: {
    severity: {
      error: { label: "Revisar primero", short: "Error", blurb: "La fecha u hora de las imágenes está mal. Las detecciones de estos despliegues tienen tiempos falsos hasta corregirlas." },
      warn: { label: "Revisar", short: "Advertencia", blurb: "Algo no cuadra en parte de las imágenes o en la ventana del despliegue." },
      info: { label: "Cobertura", short: "Info", blurb: "Las fechas parecen correctas, pero la cámara empezó tarde o se detuvo antes de la recuperación. Afecta el esfuerzo de muestreo." },
    },
    audioSeverity: {
      error: { label: "Revisar primero", blurb: "Grabaciones asignadas al sitio o al período equivocado, o una grabadora que casi no grabó." },
      warn: { label: "Revisar", blurb: "Archivos de prueba, duplicados o vacíos, huecos largos, o un reloj que parece estar en otra zona horaria." },
    },
    readySeverity: {
      error: { label: "Corregir antes de modelar", blurb: "Cada uno de estos introduce días muestreados que no lo fueron, sitios contados dos veces o imágenes que el modelo nunca vio." },
      warn: { label: "Revisar", blurb: "Datos que probablemente están bien, pero cuya interpretación cambia los resultados si no lo están." },
      info: { label: "Para tener en cuenta", blurb: "No bloquean el análisis; conviene saberlo al interpretar." },
    },
    status: {
      unscanned: "sin escanear", scanned: "escaneado", processing: "procesando", processed: "procesado",
      verified: "verificado", verified_empty: "verificado (vacío)", no_data: "sin datos",
    },
    trend: { new: "nuevo", ongoing: "persiste" },
    date: (v) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})(.*)$/.exec(String(v ?? ""));
      return m ? `${m[3]}/${m[2]}/${m[1]}${m[4]}` : v ?? "—";
    },
    tl: { images: "imágenes", recordings: "grabaciones", install: "instalación", retrieve: "recuperación", aria: (u) => `${u === "imágenes" ? "Imágenes" : "Grabaciones"} por día frente a la ventana de instalación` },
    shift: (s) => `Corrección sugerida: <strong class="mono">${s > 0 ? "+" : ""}${s} días</strong> a todas las imágenes (confirmar con la foto de instalación).`,
    whatToDo: "Qué hacer:",
    examples: "Ejemplos",
    fieldNotes: "Notas de campo:",
    qaNotes: "Notas QA:",
    facts: {
      images: "Imágenes", recordings: "Grabaciones", first: "Primera", last: "Última", window: "Instalación → recuperación",
      daysImages: "Días con imágenes", daysRecordings: "Días con grabaciones", of: "de", interval: "Intervalo", every: (m) => `cada ${m} min`,
      recorder: "Grabadora", recorders: "Grabadoras", qaWindow: "Ventana válida (QA)",
    },
    openPortal: "Abrir en el portal ↗",
    openAudio: "Abrir audio en el portal ↗",
    otherSite: (a, m, d) => `Otro sitio: ${a} · ${m} m · ${d} días a la vez`,
    records: "Registros:",
    title: (p) => `Revisión de datos de los despliegues — ${p}`,
    meta: (today, n, img, aud) => `Generado ${today} · ${n} despliegues revisados · ${img} con imágenes${aud != null ? ` · ${aud} con grabaciones` : ""}`,
    tally: {
      camera: "Cámaras", audio: "Audio", ready: "Ocupación",
      cameraPills: { error: "revisar primero", warn: "revisar", info: "cobertura" },
      readyPills: { error: "corregir", warn: "revisar", info: "info" },
      resolved: (n) => `${n} ${n === 1 ? "resuelto" : "resueltos"} desde la revisión anterior`,
    },
    summary: "Resumen",
    howto: [
      "Cada tarjeta enlaza al despliegue en el portal; las imágenes de ejemplo abren la foto directamente. La franja muestra las imágenes por día:",
      "ventana instalación → recuperación (ODK)", "días con imágenes dentro", "fuera de la ventana",
      "Horas en hora local de Ecuador (UTC−5).",
    ],
    index: "Índice",
    coverageMore: (n) => `+ ${n} grabadoras con solo cobertura, al final de Audio.`,
    cameraHeading: "Cámaras trampa",
    audioIntro: (n, schedules) =>
      `${n} despliegues con grabaciones. Los nombres de archivo traen la serie de la grabadora y la hora local, así que se comprueban la grabadora, el período y la continuidad sin abrir el audio.
    Las grabadoras están programadas ${schedules.map(([m, k]) => `cada ${m} min en ${k} despliegues`).join(" y ")}: no es un error, pero el esfuerzo por día cambia con el intervalo y ocupación debe usarlo como covariable de detección.`,
    coverageOnly: "Solo cobertura",
    coverageBlurb: (med, n, total) =>
      `Grabadoras sin otro problema que haberse detenido antes de la recuperación${med != null ? ` (mediana: ${med} días antes, en ${n} de ${total} despliegues)` : ""}. Ocupación ya toma la última grabación como fin del muestreo.`,
    daysBefore: (d) => `${d} d antes`,
    lastOn: (d) => `última ${d}`,
    readyHeading: "Preparación para ocupación",
    readyIntro: (rt) =>
      `Comprobaciones que cruzan cámaras, grabadoras, procesamiento y sitios: lo que conviene resolver antes de la próxima corrida de ocupación.
    Los sitios de BioChoco están muy juntos por diseño; ${rt.designPairs} pares de sitios distintos estuvieron instalados a la vez a entre ${rt.nearSiteM} y ${rt.designSpacingM} m. Eso no es un error de datos, pero sí una decisión de análisis (independencia entre sitios). Aquí solo se marcan los pares a menos de ${rt.nearSiteM} m, dentro del error del GPS.`,
    resolvedHeading: "Resueltos desde la revisión anterior",
    excludedCamera: "Excluidos del análisis de cámaras (no listados arriba):",
    excludedAudio: "Excluidos del análisis de audio (no listados arriba):",
    footSource: "Fuente: base de datos de producción del portal (solo lectura). Fecha de cada imagen = EXIF si existe, si no la fecha del archivo (reloj de la cámara). Ventana = fechas de instalación y recuperación de ODK, ±1 día de tolerancia.",
    footCamera: "Cámaras — las comprobaciones: reloj que no avanza (≥10 imágenes en menos de 1 h), cámara que solo tomó las fotos de instalación, día/mes intercambiados, reloj desfasado o con año incorrecto, imágenes sueltas fuera de la ventana, fechas futuras, hora del nombre de archivo distinta, inicio tardío (≥3 días) y parada temprana (≥5 días antes de recuperar).",
    footAudio: "Audio — hora tomada del nombre del archivo (SERIE_AAAAMMDD_HHMMSS, hora local de la grabadora): grabaciones antes de la instalación o después de la recuperación (±1 día; error si son ≥10 %), más de una grabadora en la carpeta, huecos de más de 24 h, grabadora que dejó de grabar en menos de 2 días, parada temprana (≥5 días), archivos repetidos, archivos de menos de 10 KB, y reloj desfasado según el patrón diario de BirdNET comparado con el del proyecto (desde 200 identificaciones con confianza ≥0,5).",
    footReady: (m) =>
      `Ocupación — cámara detenida antes de tiempo sin fin de ventana válida, inicio tardío sin inicio válido, procesamiento incompleto (&lt;90 % de las imágenes subidas pasaron por el modelo), imágenes eliminadas como vacías después del procesamiento, despliegue registrado dos veces, sitios distintos a menos de ${m} m instalados a la vez (≥1 día), coordenadas faltantes o fuera del área de estudio (±0,2° de la mediana), coordenadas idénticas entre sitios, fechas finales de cámara y grabadora que no coinciden (&gt;3 días y después de la recuperación), y más de la mitad de las identificaciones sin verificar en un despliegue verificado. El informe no incluye coordenadas.`,
    untranslated: "",
  },
  en: {
    severity: {
      error: { label: "Check first", short: "Error", blurb: "The image dates or times are wrong. Detections from these deployments carry false times until they are corrected." },
      warn: { label: "Check", short: "Warning", blurb: "Something is off in part of the images or in the deployment window." },
      info: { label: "Coverage", short: "Info", blurb: "The dates look right, but the camera started late or stopped before retrieval. This affects sampling effort." },
    },
    audioSeverity: {
      error: { label: "Check first", blurb: "Recordings assigned to the wrong site or period, or a recorder that barely recorded." },
      warn: { label: "Check", blurb: "Test, duplicate or empty files, long gaps, or a clock that seems to be in another time zone." },
    },
    readySeverity: {
      error: { label: "Fix before modelling", blurb: "Each of these adds sampled days that were not sampled, sites counted twice, or images the model never saw." },
      warn: { label: "Check", blurb: "Data that are probably fine, but would change the results if they are not." },
      info: { label: "Worth knowing", blurb: "They do not block the analysis, but matter when interpreting it." },
    },
    status: {
      unscanned: "not scanned", scanned: "scanned", processing: "processing", processed: "processed",
      verified: "verified", verified_empty: "verified (empty)", no_data: "no data",
    },
    trend: { new: "new", ongoing: "ongoing" },
    date: (v) => v ?? "—",
    tl: { images: "images", recordings: "recordings", install: "installed", retrieve: "retrieved", aria: (u) => `${u === "images" ? "Images" : "Recordings"} per day against the installation window` },
    shift: (s) => `Suggested correction: <strong class="mono">${s > 0 ? "+" : ""}${s} days</strong> on every image (confirm against the setup photo).`,
    whatToDo: "What to do:",
    examples: "Examples",
    fieldNotes: "Field notes:",
    qaNotes: "QA notes:",
    facts: {
      images: "Images", recordings: "Recordings", first: "First", last: "Last", window: "Installed → retrieved",
      daysImages: "Days with images", daysRecordings: "Days with recordings", of: "of", interval: "Interval", every: (m) => `every ${m} min`,
      recorder: "Recorder", recorders: "Recorders", qaWindow: "QA valid window",
    },
    openPortal: "Open in the portal ↗",
    openAudio: "Open audio in the portal ↗",
    otherSite: (a, m, d) => `Other site: ${a} · ${m} m · ${d} days together`,
    records: "Rows:",
    title: (p) => `Deployment data review — ${p}`,
    meta: (today, n, img, aud) => `Generated ${today} · ${n} deployments checked · ${img} with images${aud != null ? ` · ${aud} with recordings` : ""}`,
    tally: {
      camera: "Cameras", audio: "Audio", ready: "Occupancy",
      cameraPills: { error: "check first", warn: "check", info: "coverage" },
      readyPills: { error: "fix", warn: "check", info: "info" },
      resolved: (n) => `${n} resolved since the last review`,
    },
    summary: "Summary",
    howto: [
      "Each card links to the deployment in the portal; example images open the photo directly. The strip shows images per day:",
      "installation → retrieval window (ODK)", "days with images inside it", "outside the window",
      "Times are Ecuador local time (UTC−5). Field and QA notes are shown as written.",
    ],
    index: "Contents",
    coverageMore: (n) => `+ ${n} recorders with coverage only, at the end of Audio.`,
    cameraHeading: "Camera traps",
    audioIntro: (n, schedules) =>
      `${n} deployments with recordings. File names carry the recorder serial and local time, so recorder, period and continuity can be checked without opening the audio.
    Recorders are scheduled ${schedules.map(([m, k]) => `every ${m} min on ${k} deployments`).join(" and ")}: not an error, but effort per day changes with the interval and occupancy should use it as a detection covariate.`,
    coverageOnly: "Coverage only",
    coverageBlurb: (med, n, total) =>
      `Recorders whose only problem is stopping before retrieval${med != null ? ` (median: ${med} days early, on ${n} of ${total} deployments)` : ""}. Occupancy already takes the last recording as the end of sampling.`,
    daysBefore: (d) => `${d} d early`,
    lastOn: (d) => `last ${d}`,
    readyHeading: "Occupancy readiness",
    readyIntro: (rt) =>
      `Checks that cut across cameras, recorders, processing and sites: what to resolve before the next occupancy run.
    BioChoco sites are close together by design; ${rt.designPairs} pairs of different sites were deployed at the same time ${rt.nearSiteM}–${rt.designSpacingM} m apart. That is not a data error, but it is an analysis decision (independence between sites). Only pairs under ${rt.nearSiteM} m, within GPS error, are flagged here.`,
    resolvedHeading: "Resolved since the last review",
    excludedCamera: "Excluded from camera analyses (not listed above):",
    excludedAudio: "Excluded from audio analyses (not listed above):",
    footSource: "Source: the portal's production database (read-only). Each image's date = EXIF when present, otherwise the file date (the camera clock). Window = ODK installation and retrieval dates, ±1 day tolerance.",
    footCamera: "Cameras — the checks: clock that never advanced (≥10 images within 1 h), camera that only took the setup photos, day/month swapped, clock offset or wrong year, stray images outside the window, future dates, filename time mismatch, late start (≥3 days) and early stop (≥5 days before retrieval).",
    footAudio: "Audio — time taken from the file name (SERIAL_YYYYMMDD_HHMMSS, recorder local time): recordings before installation or after retrieval (±1 day; error at ≥10 %), more than one recorder in the folder, gaps over 24 h, recorder that stopped within 2 days, early stop (≥5 days), repeated files, files under 10 KB, and a clock offset judged from the BirdNET daily pattern against the project's (from 200 identifications at confidence ≥0.5).",
    footReady: (m) =>
      `Occupancy — camera stopped early with no valid end, late start with no valid start, incomplete processing (&lt;90 % of uploaded images went through the model), images deleted as blank after processing, deployment registered twice, different sites under ${m} m apart deployed together (≥1 day), missing coordinates or outside the study area (±0.2° of the median), identical coordinates across sites, camera and recorder end dates that disagree (&gt;3 days and after retrieval), and more than half of identifications unverified on a verified deployment. The report contains no coordinates.`,
  },
};

/** Finding text in the report's language; old snapshots have Spanish only. */
const tx = (f, k, lang) => (lang === "en" && f.en?.[k]) || f[k];

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function parseArgs(argv) {
  const out = { positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) out[a.slice(2)] = argv[++i];
    else out.positional.push(a);
  }
  return out;
}

const DAY = 86_400_000;
const dayMs = (d) => Date.parse(`${d}T00:00:00Z`);

/**
 * Timeline strip: the ODK install→retrieve window as a band, one bar per day
 * with images. Days outside the window are drawn in the alarm colour.
 */
export function timelineSvg(stats, { unit = "imágenes", lang = "es" } = {}) {
  const L = STRINGS[lang].tl;
  const days = Object.keys(stats.dayCounts ?? {}).sort();
  if (!days.length) return "";
  const firstImg = dayMs(days[0]);
  const lastImg = dayMs(days[days.length - 1]);
  const ws = stats.install ? dayMs(stats.install) : null;
  const we = stats.retrieve ? dayMs(stats.retrieve) : null;
  const lo = Math.min(firstImg, ws ?? firstImg) - 2 * DAY;
  const hi = Math.max(lastImg, we ?? lastImg) + 3 * DAY;
  const W = 640, H = 64, padX = 6, top = 8, base = 40;
  const x = (ms) => padX + ((ms - lo) / (hi - lo)) * (W - 2 * padX);
  const max = Math.max(...days.map((d) => stats.dayCounts[d]));
  const barW = Math.max(1.5, Math.min(8, (W - 2 * padX) / ((hi - lo) / DAY) - 1));
  let svg = `<svg class="tl" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(L.aria(unit))}">`;
  if (ws != null) {
    const x1 = x(ws), x2 = x((we ?? hi - 3 * DAY) + DAY);
    svg += `<rect class="tl-win" x="${x1.toFixed(1)}" y="${top}" width="${Math.max(2, x2 - x1).toFixed(1)}" height="${base - top}" rx="2"/>`;
  }
  for (const d of days) {
    const ms = dayMs(d);
    const inWin = ws != null && ms >= ws - DAY && (we == null || ms <= we + DAY);
    const h = Math.max(3, ((base - top - 2) * Math.sqrt(stats.dayCounts[d])) / Math.sqrt(max));
    svg += `<rect class="${inWin ? "tl-bar" : "tl-bar out"}" x="${(x(ms + DAY / 2) - barW / 2).toFixed(1)}" y="${(base - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}"><title>${d}: ${stats.dayCounts[d]} ${unit}</title></rect>`;
  }
  svg += `<line class="tl-axis" x1="${padX}" x2="${W - padX}" y1="${base}" y2="${base}"/>`;
  const labels = [];
  if (ws != null) labels.push([ws, `${L.install} ${stats.install}`, "start"]);
  if (we != null) labels.push([we + DAY, `${L.retrieve} ${stats.retrieve}`, "end"]);
  if (ws == null || firstImg < ws - DAY) labels.push([firstImg, days[0], "start"]);
  if (we != null && lastImg > we + DAY) labels.push([lastImg + DAY, days[days.length - 1], "end"]);
  labels.sort((a, b) => a[0] - b[0]);
  let lastRight = -Infinity;
  for (const [ms, text, anchor] of labels) {
    let px = x(ms);
    const approxW = text.length * 6.4;
    const left = anchor === "end" ? px - approxW : px;
    let row = 0;
    if (left < lastRight + 6) row = 1;
    px = Math.min(Math.max(px, anchor === "end" ? approxW + padX : padX), anchor === "end" ? W - padX : W - padX - approxW);
    svg += `<text class="tl-label" x="${px.toFixed(1)}" y="${base + 12 + row * 11}" text-anchor="${anchor}">${esc(text)}</text>`;
    if (row === 0) lastRight = (anchor === "end" ? px : px + approxW);
  }
  return svg + "</svg>";
}

function trendOf(dep, prevMap) {
  if (!prevMap) return null;
  return prevMap.get(dep.name) ? "ongoing" : "new";
}

function renderFinding(f, exampleHtml, ctx) {
  const { L, lang } = ctx;
  const ex = (f.evidence?.examples ?? []).map(exampleHtml).join("");
  const shift = f.evidence?.suggestedShiftDays;
  return `<div class="finding sev-${f.severity}">
        <h4><span class="pill sev-${f.severity}">${L.severity[f.severity].short}</span> ${esc(tx(f, "title", lang))}</h4>
        <p>${esc(tx(f, "detail", lang))}</p>
        ${shift ? `<p class="shift">${L.shift(shift)}</p>` : ""}
        <p class="action"><span>${L.whatToDo}</span> ${esc(tx(f, "action", lang))}</p>
        ${ex ? `<details><summary>${L.examples} (${f.evidence.examples.length})</summary><ul class="examples">${ex}</ul></details>` : ""}
      </div>`;
}

function fieldNotesHtml(dep, L) {
  const html = [dep.fieldNotes && `<p><span>${L.fieldNotes}</span> ${esc(dep.fieldNotes)}</p>`, dep.qaNotes && `<p><span>${L.qaNotes}</span> ${esc(dep.qaNotes)}</p>`]
    .filter(Boolean)
    .join("");
  return html ? `<div class="fieldnotes">${html}</div>` : "";
}

const factsHtml = (facts) =>
  `<dl class="facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd class="mono">${esc(v)}</dd></div>`).join("")}</dl>`;

function renderAudioDeployment(dep, ctx) {
  const { L, p } = ctx;
  const F = L.facts;
  const url = `${ctx.base}/audio/${dep.id}`;
  const note = ctx.audioNotes[dep.name];
  const s = dep.stats;
  const serials = Object.entries(s.serials ?? {}).sort((a, b) => b[1] - a[1]);
  const facts = [
    [F.recordings, `${s.files}`],
    [F.first, s.first ?? "—"],
    [F.last, s.last ?? "—"],
    [F.window, `${s.install ?? "—"} → ${s.retrieve ?? "—"}`],
    [F.daysRecordings, `${s.activeDays}${s.durationDays != null ? ` ${F.of} ${s.durationDays}` : ""}`],
    [F.interval, s.scheduleMinutes != null ? F.every(s.scheduleMinutes) : "—"],
    [serials.length > 1 ? F.recorders : F.recorder, serials.map(([k, v]) => (serials.length > 1 ? `${k} (${v})` : k)).join(", ") || "—"],
  ];
  const example = (e) => `<li><span class="mono">${esc(e.filename)}</span>${e.local ? ` <span class="mono muted">${esc(e.local)}</span>` : ""}</li>`;
  return `<article class="dep sev-${dep.severity}" id="${p}aud-${dep.id}">
    <header>
      <h3><a href="${url}" target="_blank" rel="noopener">${esc(dep.name)}</a></h3>
      <a class="open" href="${url}" target="_blank" rel="noopener">${L.openAudio}</a>
    </header>
    ${note ? `<p class="note">${esc(note)}</p>` : ""}
    <figure>${timelineSvg(s, { unit: L.tl.recordings, lang: ctx.lang })}</figure>
    ${factsHtml(facts)}
    ${dep.findings.map((f) => renderFinding(f, example, ctx)).join("")}
    ${fieldNotesHtml(dep, L)}
  </article>`;
}

function renderReadyDeployment(dep, ctx) {
  const { L, p } = ctx;
  const url = `${ctx.base}/camera-trap/${dep.id}`;
  const note = ctx.readyNotes[dep.name];
  const findings = dep.findings
    .map((f) => {
      let extra = "";
      if (f.evidence?.otherId) {
        const a = `<a href="${ctx.base}/camera-trap/${f.evidence.otherId}" target="_blank" rel="noopener">${esc(f.evidence.otherName)}</a>`;
        extra = `<p class="mono small">${L.otherSite(a, f.evidence.distanceM, f.evidence.overlapDays)}</p>`;
      }
      if (f.evidence?.ids?.length > 1) {
        extra = `<p class="mono small">${L.records} ${f.evidence.ids.map((id) => `<a href="${ctx.base}/camera-trap/${id}" target="_blank" rel="noopener">id ${id}</a>`).join(" · ")}</p>`;
      }
      return renderFinding(f, () => "", ctx).replace(/<\/div>$/, `${extra}</div>`);
    })
    .join("");
  return `<article class="dep sev-${dep.severity}" id="${p}occ-${dep.id}">
    <header>
      <h3><a href="${url}" target="_blank" rel="noopener">${esc(dep.name)}</a></h3>
      <span class="status">${esc(L.status[dep.status] ?? dep.status ?? "")}</span>
      <a class="open" href="${url}" target="_blank" rel="noopener">${L.openPortal}</a>
    </header>
    ${note ? `<p class="note">${esc(note)}</p>` : ""}
    ${findings}
  </article>`;
}

function renderDeployment(dep, ctx) {
  const { L, p } = ctx;
  const F = L.facts;
  const url = `${ctx.base}/camera-trap/${dep.id}`;
  const note = ctx.notes[dep.name];
  const trend = trendOf(dep, ctx.prevMap);
  const s = dep.stats;
  const facts = [
    [F.images, `${s.images}`],
    [F.first, s.first ?? "—"],
    [F.last, s.last ?? "—"],
    [F.window, `${s.install ?? "—"} → ${s.retrieve ?? "—"}`],
    [F.daysImages, `${s.activeDays}${s.durationDays != null ? ` ${F.of} ${s.durationDays}` : ""}`],
  ];
  if (dep.validStart || dep.validEnd) facts.push([F.qaWindow, `${dep.validStart ?? "—"} → ${dep.validEnd ?? "—"}`]);

  const imageLink = (e) =>
    `<li><a href="${ctx.base}/camera-trap/${dep.id}/preview/${e.imageId}" target="_blank" rel="noopener">${esc(e.filename)}</a> <span class="mono">${esc(e.local ?? "")}</span></li>`;
  const findings = dep.findings.map((f) => renderFinding(f, imageLink, ctx)).join("");

  return `<article class="dep sev-${dep.severity}" id="${p}dep-${esc(dep.name)}">
    <header>
      <h3><a href="${url}" target="_blank" rel="noopener">${esc(dep.name)}</a></h3>
      <span class="status">${esc(L.status[dep.status] ?? dep.status)}</span>
      ${trend ? `<span class="trend t-${trend}">${L.trend[trend]}</span>` : ""}
      <a class="open" href="${url}" target="_blank" rel="noopener">${L.openPortal}</a>
    </header>
    ${note ? `<p class="note">${esc(note)}</p>` : ""}
    <figure>${timelineSvg(s, { unit: L.tl.images, lang: ctx.lang })}</figure>
    ${factsHtml(facts)}
    ${findings}
    ${fieldNotesHtml(dep, L)}
  </article>`;
}

/**
 * Annotation text for a language. English lives under `annotations.en`
 * ({ summary, notes, audioNotes, readinessNotes }); anything missing there
 * falls back to the Spanish, so a partial translation still renders.
 */
function annotationsFor(annotations, lang) {
  const es = { summary: annotations.summary ?? [], notes: annotations.notes ?? {}, audioNotes: annotations.audioNotes ?? {}, readinessNotes: annotations.readinessNotes ?? {} };
  if (lang !== "en" || !annotations.en) return es;
  const en = annotations.en;
  return {
    summary: en.summary?.length ? en.summary : es.summary,
    notes: { ...es.notes, ...(en.notes ?? {}) },
    audioNotes: { ...es.audioNotes, ...(en.audioNotes ?? {}) },
    readinessNotes: { ...es.readinessNotes, ...(en.readinessNotes ?? {}) },
  };
}

/** One full copy of the report in one language. English ids carry an `en-` prefix. */
function renderBody(snapshot, { base, annotations, prevMap, lang }) {
  const L = STRINGS[lang];
  const p = lang === "en" ? "en-" : "";
  const A = annotationsFor(annotations, lang);
  const ctx = { base, notes: A.notes, prevMap, audioNotes: A.audioNotes, readyNotes: A.readinessNotes, L, lang, p };
  const active = snapshot.deployments.filter((d) => !d.excludedCamera);
  const excluded = snapshot.deployments.filter((d) => d.excludedCamera);
  const t = snapshot.totals;
  const title0 = (d, pick = d.findings[0]) => esc(tx(pick, "title", lang));

  const resolved = prevMap ? [...prevMap.keys()].filter((n) => !active.some((d) => d.name === n)) : [];

  const index = active
    .map(
      (d) =>
        `<li><a href="#${p}dep-${esc(d.name)}"><span class="dot sev-${d.severity}"></span>${esc(d.name)}</a><span class="idx-what">${title0(d)}${d.findings.length > 1 ? ` +${d.findings.length - 1}` : ""}</span></li>`,
    )
    .join("");

  const sections = ["error", "warn", "info"]
    .map((sev) => {
      const deps = active.filter((d) => d.severity === sev);
      if (!deps.length) return "";
      return `<section class="group">
        <h3 class="sub"><span class="pill sev-${sev}">${deps.length}</span> ${L.severity[sev].label}</h3>
        <p class="blurb">${L.severity[sev].blurb}</p>
        ${deps.map((d) => renderDeployment(d, ctx)).join("")}
      </section>`;
    })
    .join("");

  const summary = A.summary.map((s) => `<li>${esc(s)}</li>`).join("");

  // ---- Audio --------------------------------------------------------------
  const audio = snapshot.audio ?? null;
  const aActive = audio ? audio.deployments.filter((d) => !d.excludedAudio) : [];
  const aCards = aActive.filter((d) => d.severity !== "info");
  // Recorders whose only finding is coverage: one line each, not a card.
  const aCoverage = aActive.filter((d) => d.severity === "info");
  const at = audio?.totals;
  const earlyOf = (d) => d.findings.find((f) => f.check === "audio_early_stop")?.evidence?.earlyDays ?? null;
  const allEarly = aActive.map(earlyOf).filter((x) => x != null).sort((a, b) => a - b);
  const medianEarly = allEarly.length ? allEarly[Math.floor(allEarly.length / 2)] : null;
  const schedules = Object.entries(at?.scheduleMinutes ?? {}).sort((a, b) => Number(a[0]) - Number(b[0]));
  const audioIndex = aCards
    .map((d) => `<li><a href="#${p}aud-${d.id}"><span class="dot sev-${d.severity}"></span>${esc(d.name)}</a><span class="idx-what">${title0(d, d.findings.find((f) => f.severity !== "info"))}</span></li>`)
    .join("");
  const audioGroups = ["error", "warn"]
    .map((sev) => {
      const deps = aCards.filter((d) => d.severity === sev);
      if (!deps.length) return "";
      return `<section class="group">
        <h3 class="sub"><span class="pill sev-${sev}">${deps.length}</span> ${L.audioSeverity[sev].label}</h3>
        <p class="blurb">${L.audioSeverity[sev].blurb}</p>
        ${deps.map((d) => renderAudioDeployment(d, ctx)).join("")}
      </section>`;
    })
    .join("");
  const coverageRows = aCoverage
    .map((d) => {
      const other = d.findings.filter((f) => f.check !== "audio_early_stop");
      const early = earlyOf(d);
      return `<li><a class="mono" href="${ctx.base}/audio/${d.id}" target="_blank" rel="noopener">${esc(d.name)}</a><span class="mono">${early != null ? L.daysBefore(early) : "—"}</span><span class="muted">${esc([L.lastOn(L.date(d.stats.last?.slice(0, 10))), ...other.map((f) => tx(f, "title", lang))].join(" · "))}</span></li>`;
    })
    .join("");
  const audioSection = !audio
    ? ""
    : `<section class="part" id="${p}audio">
    <h2>Audio</h2>
    <p class="blurb">${L.audioIntro(at.withAudio, schedules)}</p>
    ${audioGroups}
    ${aCoverage.length ? `<section class="group">
      <h3 class="sub"><span class="pill sev-info">${aCoverage.length}</span> ${L.coverageOnly}</h3>
      <p class="blurb">${L.coverageBlurb(medianEarly, allEarly.length, at.withAudio)}</p>
      <ul class="cov">${coverageRows}</ul>
    </section>` : ""}
  </section>`;

  // ---- Occupancy readiness -------------------------------------------------
  const ready = snapshot.readiness ?? null;
  const rt = ready?.totals;
  const readyIndex = (ready?.deployments ?? [])
    .filter((d) => d.severity !== "info")
    .map((d) => `<li><a href="#${p}occ-${d.id}"><span class="dot sev-${d.severity}"></span>${esc(d.name)}</a><span class="idx-what">${title0(d)}${d.findings.length > 1 ? ` +${d.findings.length - 1}` : ""}</span></li>`)
    .join("");
  const readyGroups = ["error", "warn", "info"]
    .map((sev) => {
      const deps = (ready?.deployments ?? []).filter((d) => d.severity === sev);
      if (!deps.length) return "";
      return `<section class="group">
        <h3 class="sub"><span class="pill sev-${sev}">${deps.length}</span> ${L.readySeverity[sev].label}</h3>
        <p class="blurb">${L.readySeverity[sev].blurb}</p>
        ${deps.map((d) => renderReadyDeployment(d, ctx)).join("")}
      </section>`;
    })
    .join("");
  const readySection = !ready
    ? ""
    : `<section class="part" id="${p}ocupacion">
    <h2>${L.readyHeading}</h2>
    <p class="blurb">${L.readyIntro(rt)}</p>
    ${readyGroups}
  </section>`;

  const tallyRow = (label, href, bySev, labels) =>
    `<div class="tally-row"><a href="${href}">${label}</a><span class="pills">${["error", "warn", "info"]
      .filter((k) => labels[k])
      .map((k) => `<span class="pill sev-${k}">${bySev?.[k] ?? 0} ${labels[k]}</span>`)
      .join("")}</span></div>`;
  const T = L.tally;

  return `<main lang="${lang}">
  <header style="display:grid;gap:8px">
    <h1>${esc(L.title(snapshot.project))}</h1>
    <p class="meta">${esc(L.meta(L.date(snapshot.today), t.deployments, t.withImages, at ? at.withAudio : null))}</p>
    <div class="tally">
      ${tallyRow(T.camera, `#${p}camaras`, t.bySeverity, T.cameraPills)}
      ${at ? tallyRow(T.audio, `#${p}audio`, at.bySeverity, T.cameraPills) : ""}
      ${rt ? tallyRow(T.ready, `#${p}ocupacion`, rt.bySeverity, T.readyPills) : ""}
      ${prevMap ? `<div class="tally-row"><span></span><span class="pills"><span class="pill" style="border:1px solid var(--line)">${T.resolved(resolved.length)}</span></span></div>` : ""}
    </div>
  </header>

  ${summary ? `<section class="summary"><h2>${L.summary}</h2><ul>${summary}</ul></section>` : ""}

  <section class="howto">
    <p>${L.howto[0]}
    <span class="legend"><span class="swatch" style="background:var(--win)"></span>${L.howto[1]}</span>,
    <span class="legend"><span class="swatch" style="background:var(--accent)"></span>${L.howto[2]}</span>,
    <span class="legend"><span class="swatch" style="background:var(--err)"></span>${L.howto[3]}</span>.</p>
    <p>${L.howto[4]}</p>
  </section>

  <nav class="toc" aria-label="${L.index}">
    <h2>${L.index}</h2>
    <h3 class="sub"><a href="#${p}camaras">${T.camera}</a></h3><ul class="index">${index}</ul>
    ${audioIndex ? `<h3 class="sub"><a href="#${p}audio">Audio</a></h3><ul class="index">${audioIndex}</ul>${aCoverage.length ? `<p class="meta">${L.coverageMore(aCoverage.length)}</p>` : ""}` : ""}
    ${readyIndex ? `<h3 class="sub"><a href="#${p}ocupacion">${L.readyHeading}</a></h3><ul class="index">${readyIndex}</ul>` : ""}
  </nav>

  <section class="part" id="${p}camaras">
    <h2>${L.cameraHeading}</h2>
    ${sections}
  </section>

  ${audioSection}

  ${readySection}

  ${resolved.length ? `<section class="group"><h2>${L.resolvedHeading}</h2><p class="blurb">${resolved.map(esc).join(", ")}</p></section>` : ""}

  <footer class="foot">
    ${excluded.length ? `<p>${L.excludedCamera} ${excluded.map((d) => esc(d.name)).join(", ")}.</p>` : ""}
    <p>${L.footSource}</p>
    ${at?.excluded?.length ? `<p>${L.excludedAudio} ${at.excluded.map(esc).join(", ")}.</p>` : ""}
    <p>${L.footCamera}</p>
    ${at ? `<p>${L.footAudio}</p>` : ""}
    ${rt ? `<p>${L.footReady(rt.nearSiteM)}</p>` : ""}
  </footer>
</main>`;
}

/**
 * Language switch. Spanish is the default for anyone whose browser is set
 * to Spanish (the field team); everyone else lands on English. A choice is
 * remembered per browser, and a `#en-…` link opens English. Switching keeps
 * the reader on the same card.
 */
const LANG_SCRIPT = `<script>{
const root = document.documentElement;
const key = "biochoco-anomaly-lang";
let saved = null;
try { saved = localStorage.getItem(key); } catch (e) {}
const fromHash = location.hash.startsWith("#en-") ? "en" : null;
const initial = fromHash || saved || ((navigator.language || "es").toLowerCase().startsWith("es") ? "es" : "en");
const buttons = document.querySelectorAll(".lang button");
function apply(lang) {
  root.dataset.lang = lang;
  root.lang = lang;
  for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.lang === lang));
}
function counterpart(id, lang) {
  const bare = id.startsWith("en-") ? id.slice(3) : id;
  return document.getElementById(lang === "en" ? "en-" + bare : bare);
}
function visibleAnchor() {
  const main = document.querySelector('main[lang="' + root.dataset.lang + '"]');
  // The card being read (or else the section): bottom below the switch,
  // top in the upper half of the screen.
  for (const sel of [".dep", ".part"]) {
    for (const el of main.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.bottom > 80 && r.top < innerHeight / 2) return el.id;
    }
  }
  return null;
}
apply(initial);
if (fromHash) { const el = document.getElementById(location.hash.slice(1)); if (el) el.scrollIntoView(); }
for (const b of buttons) b.addEventListener("click", () => {
  const lang = b.dataset.lang;
  if (lang === root.dataset.lang) return;
  const at = visibleAnchor();
  apply(lang);
  try { localStorage.setItem(key, lang); } catch (e) {}
  const el = at && counterpart(at, lang);
  if (el) el.scrollIntoView(); else window.scrollTo(0, 0);
});
}</script>`;

export function renderReport(snapshot, { base = "https://portal.fcat-ecuador.org", annotations = {}, previous = null, langs = ["es", "en"] } = {}) {
  const prevMap = previous ? new Map(previous.deployments.filter((d) => !d.excludedCamera).map((d) => [d.name, d])) : null;
  const opts = { base: base.replace(/\/$/, ""), annotations, prevMap };
  const bodies = langs.map((lang) => renderBody(snapshot, { ...opts, lang })).join("\n");
  const toggle =
    langs.length > 1
      ? `<div class="lang" role="group" aria-label="Idioma / Language">${langs
          .map((l) => `<button type="button" data-lang="${l}" aria-pressed="${l === langs[0]}">${l === "es" ? "Español" : "English"}</button>`)
          .join("")}</div>`
      : "";

  return `<title>Anomalías de datos BioChoco</title>
<meta name="claude:search" content="Bilingual (Spanish and English) report of anomalies in camera-trap and acoustic recorder data from a wildlife monitoring project, with a language switch. It lists deployments with stopped or offset clocks, dates outside the installation window, recorders that stopped, and problems that affect occupancy models, with notes and links for each case. Cards per deployment with a timeline of images per day.">
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Public+Sans:wght@400;600;700&family=IBM+Plex+Mono:wght@400;500&display=swap">
<style>
/* Layout: a single reading column; one card per flagged deployment, grouped by severity, each with a window-vs-images timeline strip. */
:root {
  --bg: #f6f7f4; --surface: #ffffff; --fg: #1d2420; --muted: #5d6a62; --line: #d9ded8;
  --accent: #2f6b4f; --win: #dbe9df;
  --err: #b3261e; --err-bg: #fbe9e7; --warn: #8a5a00; --warn-bg: #fdf1d8; --info: #3c5a86; --info-bg: #e7eef8;
  --f-body: "Public Sans", system-ui, -apple-system, "Segoe UI", sans-serif;
  --f-mono: "IBM Plex Mono", ui-monospace, Menlo, monospace;
}
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {
  --bg: #121614; --surface: #1a201d; --fg: #e4e9e5; --muted: #9aa69f; --line: #2c3530;
  --accent: #7fc4a0; --win: #22392c;
  --err: #ff8a80; --err-bg: #3a1f1d; --warn: #f0c060; --warn-bg: #362b14; --info: #9db8e8; --info-bg: #1d2738; color-scheme: dark; } }
:root[data-theme="dark"] {
  --bg: #121614; --surface: #1a201d; --fg: #e4e9e5; --muted: #9aa69f; --line: #2c3530;
  --accent: #7fc4a0; --win: #22392c;
  --err: #ff8a80; --err-bg: #3a1f1d; --warn: #f0c060; --warn-bg: #362b14; --info: #9db8e8; --info-bg: #1d2738; color-scheme: dark; }
body { background: var(--bg); color: var(--fg); font: 15px/1.55 var(--f-body); }
main { max-width: 860px; margin: 0 auto; padding-block: 32px 64px; padding-left: max(16px, env(safe-area-inset-left, 0px)); padding-right: max(16px, env(safe-area-inset-right, 0px)); display: grid; gap: 28px; }
main + main { display: none; }
:root[data-lang] main { display: none; }
:root[data-lang="es"] main[lang="es"], :root[data-lang="en"] main[lang="en"] { display: grid; }
.lang { position: sticky; top: 0; z-index: 2; display: flex; justify-content: flex-end; gap: 0; max-width: 860px; margin: 0 auto; padding: 10px max(16px, env(safe-area-inset-right, 0px)) 0 16px; pointer-events: none; }
.lang button { pointer-events: auto; font: 600 0.85rem var(--f-body); color: var(--fg); background: var(--surface); border: 1px solid var(--line); padding: 8px 14px; min-height: 40px; cursor: pointer; }
.lang button:first-child { border-radius: 999px 0 0 999px; }
.lang button:last-child { border-radius: 0 999px 999px 0; border-left: 0; }
.lang button[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: var(--surface); }
.lang button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
h1, h2, h3, h4 { text-wrap: balance; margin: 0; line-height: 1.25; }
h1 { font-size: 1.75rem; }
h2 { font-size: 1.25rem; display: flex; align-items: center; gap: 10px; }
p { margin: 0; }
a { color: var(--accent); }
a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.mono { font-family: var(--f-mono); font-size: 0.86em; font-variant-numeric: tabular-nums; }
.meta { color: var(--muted); font-size: 0.9rem; }
.pill { display: inline-flex; align-items: center; padding: 1px 9px; border-radius: 999px; font-size: 0.78rem; font-weight: 600; letter-spacing: 0.02em; }
.pill.sev-error { background: var(--err-bg); color: var(--err); }
.pill.sev-warn { background: var(--warn-bg); color: var(--warn); }
.pill.sev-info { background: var(--info-bg); color: var(--info); }
.summary { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 16px 20px; display: grid; gap: 8px; }
.summary ul { margin: 0; padding-left: 20px; display: grid; gap: 4px; }
.howto { color: var(--muted); font-size: 0.9rem; display: grid; gap: 6px; }
.legend { display: inline-flex; align-items: center; gap: 6px; }
.swatch { width: 14px; height: 10px; border-radius: 2px; display: inline-block; }
.index { columns: 2 280px; column-gap: 24px; padding: 0; margin: 0; list-style: none; }
.index li { break-inside: avoid; padding: 3px 0; display: flex; gap: 8px; align-items: baseline; min-width: 0; }
.index a { font-weight: 600; text-decoration: none; white-space: nowrap; display: inline-flex; align-items: center; gap: 6px; }
.idx-what { color: var(--muted); font-size: 0.85rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
.dot.sev-error { background: var(--err); } .dot.sev-warn { background: var(--warn); } .dot.sev-info { background: var(--info); }
.group { display: grid; gap: 14px; }
.blurb { color: var(--muted); max-width: 65ch; }
.dep { background: var(--surface); border: 1px solid var(--line); border-left: 4px solid var(--line); border-radius: 6px; padding: 16px 20px; display: grid; gap: 12px; min-width: 0; scroll-margin-top: 64px; }
.dep.sev-error { border-left-color: var(--err); } .dep.sev-warn { border-left-color: var(--warn); } .dep.sev-info { border-left-color: var(--info); }
.dep header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 12px; }
.dep h3 { font-size: 1.2rem; font-family: var(--f-mono); font-weight: 500; }
.dep h3 a { color: var(--fg); }
.status { color: var(--muted); font-size: 0.85rem; }
.trend { font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); border: 1px solid var(--line); border-radius: 4px; padding: 0 6px; }
.trend.t-new { color: var(--accent); border-color: var(--accent); }
.open { margin-left: auto; font-weight: 600; font-size: 0.9rem; }
.note { border-left: 3px solid var(--accent); padding-left: 12px; }
figure { margin: 0; overflow-x: auto; }
.tl { width: 100%; min-width: 420px; height: auto; display: block; }
.tl-win { fill: var(--win); }
.tl-bar { fill: var(--accent); } .tl-bar.out { fill: var(--err); }
.tl-axis { stroke: var(--line); stroke-width: 1; }
.tl-label { fill: var(--muted); font: 10px var(--f-mono); }
.facts { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 8px 16px; margin: 0; }
.facts div { min-width: 0; }
.facts dt { font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
.facts dd { margin: 0; overflow-wrap: anywhere; }
.finding { display: grid; gap: 6px; padding-top: 10px; border-top: 1px solid var(--line); }
.finding h4 { font-size: 1rem; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.finding p { max-width: 70ch; }
.action span, .fieldnotes span { font-weight: 600; }
.shift { color: var(--fg); }
details summary { cursor: pointer; color: var(--accent); font-size: 0.9rem; }
.examples { margin: 6px 0 0; padding-left: 20px; display: grid; gap: 2px; }
.fieldnotes { background: var(--bg); border-radius: 4px; padding: 10px 12px; font-size: 0.9rem; display: grid; gap: 4px; }
.part { display: grid; gap: 18px; scroll-margin-top: 64px; }
.part > h2 { font-size: 1.45rem; padding-bottom: 6px; border-bottom: 2px solid var(--fg); }
h3.sub { font-size: 1.05rem; display: flex; align-items: center; gap: 8px; }
h3.sub a { color: var(--fg); }
.toc { display: grid; gap: 10px; }
.tally { display: grid; gap: 6px; }
.tally-row { display: grid; grid-template-columns: 6.5em minmax(0, 1fr); align-items: baseline; gap: 8px; }
.tally-row > a { font-weight: 600; text-decoration: none; }
.pills { display: flex; flex-wrap: wrap; gap: 6px; }
.muted { color: var(--muted); }
.small { font-size: 0.82rem; }
.cov { list-style: none; margin: 0; padding: 0; display: grid; border-top: 1px solid var(--line); }
.cov li { display: grid; grid-template-columns: 9em 7em minmax(0, 1fr); gap: 4px 12px; padding: 6px 2px; border-bottom: 1px solid var(--line); align-items: baseline; font-size: 0.92rem; }
@media (max-width: 520px) { .cov li { grid-template-columns: 1fr auto; } .cov li .muted { grid-column: 1 / -1; } }
.foot { color: var(--muted); font-size: 0.85rem; display: grid; gap: 6px; border-top: 1px solid var(--line); padding-top: 16px; }
</style>
${toggle}
${bodies}
${toggle ? LANG_SCRIPT : ""}`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const [snapPath] = args.positional;
  if (!snapPath) {
    console.error("usage: render-anomaly-report.mjs <snapshot.json> [--annotations f] [--previous f] [--base url] [--out f]");
    process.exit(2);
  }
  const snapshot = JSON.parse(readFileSync(snapPath, "utf8"));
  const annotations = args.annotations ? JSON.parse(readFileSync(args.annotations, "utf8")) : {};
  const previous = args.previous ? JSON.parse(readFileSync(args.previous, "utf8")) : null;
  const html = renderReport(snapshot, { base: args.base, annotations, previous });
  if (args.out) {
    writeFileSync(args.out, html);
    console.error(`wrote ${args.out}`);
  } else process.stdout.write(html);
}

if (!process.env.VITEST) main();
