// Batches of exported pages for an extraction session (C11, B22), each with the known gaps the manifest
// records for it, so a proposal drawn from a partial source is marked as such (B18). An ExtractPage is offered and
// finished by fact, so a later export brings back only what it added (B8, ADR 0011).
import { topicOf } from "../lib/architecture-topics.mjs";
import { bestKind } from "../lib/evidence-kind.mjs";
import { extractPageGaps } from "../lib/fact-evidence.mjs";

/** @typedef {import("../lib/extract-store.mjs").ExtractData} ExtractData Everything in content/_repository/ at one revision. */
/** @typedef {import("./evidence.mjs").Evidence} Evidence Everything an extraction session works from. */

/**
 * @typedef {{placeholders: {macro: string, line: number}[], skippedAttachments: string[]}} PageGaps
 */

/** The exported entries of a manifest, in item order. */
const exportedItems = (manifest) => (manifest.items ?? []).filter((item) => item.outcome === "exported" && item.path);

/**
 * The known gaps of every exported page, from the manifest.
 * @param {import("../export/manifest.mjs").ExportManifestData} manifest The approved manifest.
 * @returns {Map<string, PageGaps>} Page path → gaps, for every exported page (empty arrays when none).
 */
export function pageGaps(manifest) {
  const gaps = new Map();
  for (const item of exportedItems(manifest)) {
    gaps.set(item.path, {
      // A placeholder in the page's comments file is not a gap in the page itself (B9).
      placeholders: (item.placeholders ?? []).filter((p) => !p.file).map(({ macro, line }) => ({ macro, line })),
      skippedAttachments: (item.attachments ?? []).filter((a) => a.outcome === "attachment-skipped").map((a) => a.filename),
    });
  }
  return gaps;
}

const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** Each ExtractPage that holds a fact, in path order, with the ids of its facts that are not superseded. */
const extractPages = (extract) => [...extractPageGaps(extract)]
  .map(([path, { facts }]) => ({ path, current: [...facts].filter(([, { superseded }]) => !superseded).map(([id]) => id) }))
  .sort(byPath);

/** An ExtractPage in a batch, with the facts still to read. */
function extractEntry(extract, path, ids) {
  const [, number] = /-(\d+)\.md$/.exec(path);
  return {
    path,
    id: path,
    title: `${topicOf(extract.facts.get(ids[0]).topic).title}, page ${Number(number)}`,
    partialSource: false,
    gaps: { placeholders: [], skippedAttachments: [] },
    facts: ids.map((id) => {
      const { statement, citations, confirmation } = extract.facts.get(id);
      return { id, statement, lines: extract.lineRanges.get(id), evidenceKind: bestKind(citations.map(({ evidenceKind }) => evidenceKind)), confirmed: confirmation !== null };
    }),
  };
}

/**
 * The next batch of pages not yet done, in path order (B22, B8). An ExtractPage is offered while it has a current fact whose id is not in progress.factsDone; its entry carries those facts only.
 * @param {{manifest: import("../export/manifest.mjs").ExportManifestData, extract?: ExtractData|null, progress: import("./progress.mjs").ExtractionProgressData, size: number}} input Manifest, extract (default none), progress and batch size.
 * @returns {{path: string, id: string, title: string, partialSource: boolean, gaps: PageGaps, facts?: {id: string, statement: string, lines: [number, number], evidenceKind: string, confirmed: boolean}[]}[]} Up to size pages, exported pages first and then extract pages; partialSource is true when a page has any placeholder or skipped attachment (B18). For an extract page, id is its path and title its topic's title and page number.
 */
export function nextBatch({ manifest, extract = null, progress, size }) {
  const factsDone = new Set(progress.factsDone);
  const unread = extractPages(extract)
    .map(({ path, current }) => ({ path, ids: current.filter((id) => !factsDone.has(id)) }))
    .filter(({ ids }) => ids.length)
    .map(({ path, ids }) => extractEntry(extract, path, ids));
  return [...exportedBatch(manifest, progress), ...unread].slice(0, size);
}

/** The exported pages not yet done, in path order, each with its known gaps. */
function exportedBatch(manifest, progress) {
  const gaps = pageGaps(manifest);
  const done = new Set(progress.pagesDone);
  return exportedItems(manifest)
    .filter((item) => !done.has(item.path))
    .sort(byPath)
    .map((item) => {
      const pageGap = gaps.get(item.path);
      return {
        path: item.path,
        id: item.id,
        title: item.title,
        partialSource: pageGap.placeholders.length > 0 || pageGap.skippedAttachments.length > 0,
        gaps: pageGap,
      };
    });
}

/**
 * Marks pages as done, keeping pagesDone sorted and unique. For an ExtractPage it adds its current facts to progress.factsDone, sorted by number, and leaves pagesDone alone.
 * @param {import("./progress.mjs").ExtractionProgressData} progress The record (changed in place).
 * @param {string[]} paths Page paths.
 * @param {import("../export/manifest.mjs").ExportManifestData} manifest The manifest the paths must belong to.
 * @param {ExtractData|null} [extract] The extract that the other paths must belong to (default none).
 * @returns {void}
 * @throws {Error} "<path> is not an exported page" when a path is neither an exported page in the manifest nor an ExtractPage that holds a fact.
 */
export function markPagesDone(progress, paths, manifest, extract = null) {
  const exported = new Set(exportedItems(manifest).map((item) => item.path));
  const factsOn = new Map(extractPages(extract).map(({ path, current }) => [path, current]));
  for (const path of paths) if (!exported.has(path) && !factsOn.has(path)) throw new Error(`${path} is not an exported page`);
  progress.pagesDone = [...new Set([...progress.pagesDone, ...paths.filter((path) => exported.has(path))])].sort();
  const read = paths.flatMap((path) => factsOn.get(path) ?? []);
  // The field is there only once a fact is done, so a Confluence group's record stays as it was (Q8).
  if (read.length) progress.factsDone = [...new Set([...(progress.factsDone ?? []), ...read])].sort((a, b) => a.slice(1) - b.slice(1));
}

/**
 * How many pages a session covers and how many are done, across both sources.
 * @param {{evidence: Evidence, progress: import("./progress.mjs").ExtractionProgressData}} input The evidence and the record.
 * @returns {{done: number, total: number}} The counts; an ExtractPage is done when every current fact is. A page in the record that the current export no longer holds, because a later export renamed, removed or failed it, is not counted as done.
 */
export function pageCounts({ evidence: { manifest, extract }, progress }) {
  const factsDone = new Set(progress.factsDone), pages = extractPages(extract);
  const finished = pages.filter(({ current }) => current.every((id) => factsDone.has(id))).length;
  const exported = new Set(exportedItems(manifest).map((item) => item.path));
  return { done: progress.pagesDone.filter((path) => exported.has(path)).length + finished, total: pageGaps(manifest).size + pages.length };
}
