// What is in a source, and how far behind it the extract is (B31, B52). Neither reads what a file holds.
import { posix } from "node:path";
import { scanText } from "../lib/content-scanner.mjs";
import { applyRules, areaOf } from "../lib/path-rules.mjs";
import { displayField } from "../lib/safe-text.mjs";
import { readRenames } from "./compare.mjs";
import { lastChanges } from "./history.mjs";
import { compareByContent } from "./re-export.mjs";

/** @typedef {import("../lib/group-config.mjs").PathRule} PathRule A configured selection rule. */
/** @typedef {import("../lib/repository-manifest.mjs").RepositoryManifest} RepositoryManifest The published accounting. */
/** @typedef {import("./source-reader.mjs").SourceReader} SourceReader The only way to the source's contents. */
/** @typedef {import("./source-reader.mjs").TreeEntry} TreeEntry One entry of the tree at a commit. */
/** @typedef {{area: string, files: number, types: {extension: string, files: number}[], lastChanged: string|null, matched: number, leftOut: boolean}} SurveyArea One top-level area. matched counts the files that the path rules select. */

const MOST_TYPES = 5;
const SUBMODULE = "160000";

const takes = (rules, path) => {
  const { matched, excluded } = applyRules(rules, path);
  return matched && !excluded;
};
const latest = (a, b) => (a === null || (b !== null && b > a) ? b : a);
const typeOf = ({ path, mode }) => (mode === SUBMODULE ? "(submodule)" : posix.extname(path).toLowerCase() || "(none)");

/**
 * What is in a source at a commit, without reading any file's content (B52).
 * @param {{entries: TreeEntry[], dates: Map<string, {date: string, certainty: string}>, rules: PathRule[]}} input The tree, every path's last change, and the path rules so far, which may be none.
 * @returns {SurveyArea[]} Areas in name order; types in lower case, by count then name, at most 5; lastChanged is the latest of the area's files; leftOut when there are rules and they select none of its files, also because they exclude them.
 */
export function surveyAreas({ entries, dates, rules }) {
  const areas = Map.groupBy(entries, ({ path }) => areaOf(path));
  return [...areas.keys()].sort().map((area) => {
    const files = areas.get(area);
    const types = [...Map.groupBy(files, typeOf)].map(([extension, { length }]) => ({ extension, files: length }))
      .sort((a, b) => b.files - a.files || (a.extension < b.extension ? -1 : 1)).slice(0, MOST_TYPES);
    const matched = files.filter(({ path }) => takes(rules, path)).length;
    return { area, files: files.length, types, lastChanged: files.reduce((date, { path }) => latest(date, dates.get(path)?.date ?? null), null), matched, leftOut: rules.length > 0 && matched === 0 };
  });
}

/**
 * How far behind the extract is (B31).
 * @param {{before: RepositoryManifest, entries: TreeEntry[], rules: PathRule[], renames: Map<string, string>}} input The published manifest, the tree at the head of the branch, the configured rules and Git's renames.
 * @returns {{added: number, changed: number, removed: number}} Counts of selected paths. A rename with the same content is none of them.
 */
export function countBehind({ before, entries, rules, renames }) {
  const now = new Map(entries.filter(({ path }) => takes(rules, path)).map(({ path, mode, contentId }) => [path, mode === SUBMODULE ? null : contentId]));
  // The source's InternalOntology is exported whatever the rules say (B42).
  const ontology = before.ontology && entries.find(({ path }) => path === (renames.get(before.ontology.path) ?? before.ontology.path));
  if (ontology) now.set(ontology.path, ontology.contentId);
  const counts = { added: 0, changed: 0, removed: 0 };
  for (const { path, contentId } of before.paths) {
    if (!takes(before.rules, path) && path !== before.ontology?.path) continue;
    const name = renames.get(path) ?? path;
    if (!now.has(name)) counts.removed++;
    else if (now.get(name) !== contentId) counts.changed++;
    now.delete(name);
  }
  counts.added = now.size;
  return counts;
}

// The survey shows names from the source. One that is suspected of holding a secret must not stop the whole of it.
const cell = (text) => (scanText(text).length ? "(withheld: a secret is suspected)" : displayField(text).replaceAll("|", "\\|"));

/**
 * The survey as the owner team sees it.
 * @param {SurveyArea[]} areas From surveyAreas.
 * @returns {string} A Markdown table, and the areas that the path rules leave out, if any.
 */
export function formatSurvey(areas) {
  const leftOut = areas.filter((each) => each.leftOut);
  return [
    ["| Area | Files | Types | Last changed |", "| --- | --- | --- | --- |", ...areas.map(({ area, files, types, lastChanged }) => `| ${cell(area)} | ${files} | ${types.map((type) => `${cell(type.extension)} ${type.files}`).join(", ")} | ${lastChanged ?? "unknown"} |`)].join("\n"),
    "The root folder's own files are under \".\". A date cannot be earlier than the history that the source still has.",
    ...(leftOut.length ? [`Left out by the path rules: ${leftOut.map(({ area }) => cell(area)).join(", ")}`] : []),
  ].join("\n\n") + "\n";
}

/**
 * Surveys a source at a commit (B52).
 * @param {{reader: SourceReader, commit: string, rules: PathRule[]}} input The reader, the commit and the path rules so far.
 * @returns {Promise<SurveyArea[]>} The areas.
 */
export async function surveySource({ reader, commit, rules }) {
  const entries = await reader.tree(commit);
  return surveyAreas({ entries, rules, dates: await lastChanges({ reader, commit, paths: entries.map(({ path }) => path) }) });
}

async function dateOf(reader, commit) {
  const date = (await reader.git("log", "-1", "--no-show-signature", "--no-color", "--format=%as", commit)).toString().trim();
  return /^\d{4}-\d\d-\d\d$/.test(date) ? date : "date unknown";
}

/** The renames that content alone shows, for when the approved commit is gone (B40). */
function renamesByContent(before, entries) {
  const { pathNow } = compareByContent({ before, entries });
  return new Map(before.paths.map(({ path }) => [path, pathNow(path)]).filter(([path, now]) => now !== null && now !== path));
}

/**
 * Compares the approved export with the source as it is now (B31). It changes nothing.
 * @param {{reader: SourceReader, before: RepositoryManifest, head: string, rules: PathRule[]}} input The reader, the published manifest, the commit that the configured revision leads to, and the configured rules.
 * @returns {Promise<{approved: {commit: string, date: string}, head: {commit: string, date: string}, counts: {added: number, changed: number, removed: number}}>} Both commits with their dates, or "date unknown", and the counts.
 */
export async function compareWithSource({ reader, before, head, rules }) {
  const approved = before.source.commit, readable = await reader.has(approved);
  const entries = await reader.tree(head);
  const counts = countBehind({ before, entries, rules, renames: readable ? await readRenames(reader, approved, head) : renamesByContent(before, entries) });
  return { approved: { commit: approved, date: readable ? await dateOf(reader, approved) : "it can no longer be read from the source" }, head: { commit: head, date: await dateOf(reader, head) }, counts };
}
