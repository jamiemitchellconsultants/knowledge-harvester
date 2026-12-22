import { byFactNumber } from "../lib/extract-changes.mjs";
import { PATH_OUTCOMES } from "../lib/repository-manifest.mjs";
import { kindsNotFound } from "./start.mjs";

/** @typedef {import("./progress.mjs").RepositoryProgress} RepositoryProgress The saved export. */
/** @typedef {import("../lib/repository-manifest.mjs").ManifestPath} ManifestPath One matched path. */
/** @typedef {import("../lib/repository-manifest.mjs").ChangeEntry} ChangeEntry One entry of the change list. */
/** @typedef {import("../lib/repository-manifest.mjs").RepositoryManifest} RepositoryManifest The published accounting. */

/**
 * Works out each path's ManifestOutcome from the facts that cite it (B13, B29): exported when a fact that is not superseded cites it, otherwise unused with the team's reason or "Read; no fact cites it.". A path that was excluded, unsupported or failed keeps its state.
 * @param {RepositoryProgress} progress The record.
 * @returns {ManifestPath[]} Every matched path, in path order.
 */
export function outcomesOf(progress) {
  const cited = new Set(Object.values(progress.facts).filter(({ superseded }) => !superseded).flatMap(({ citations }) => citations.map(({ path }) => path)));
  return Object.keys(progress.paths).sort().map((path) => {
    const state = progress.paths[path];
    const { contentId, lines, evidenceKind, encoding, decisionStatus, lastChanged, renamedFrom } = state;
    let { outcome, reason } = state;
    if (outcome === null) [outcome, reason] = cited.has(path) ? ["exported", null] : ["unused", state.unusedReason ?? "Read; no fact cites it."];
    return { path, outcome, reason, contentId, lines, evidenceKind, encoding, decisionStatus, lastChanged, renamedFrom };
  });
}

/**
 * A record's facts in the order of their numbers.
 * @param {RepositoryProgress} progress The record.
 * @returns {import("./progress.mjs").WorkingFact[]} The facts.
 */
export function factsInOrder(progress) {
  return Object.values(progress.facts).sort(byFactNumber);
}

/**
 * Builds the manifest of a finished run.
 * @param {{progress: RepositoryProgress, changes: ChangeEntry[]}} input The record and the change list.
 * @returns {RepositoryManifest} The manifest, with a search for each fact that has names.
 */
export function buildRepositoryManifest({ progress, changes }) {
  const { run, nextFact, unmatched, ontology, disagreements } = progress;
  const paths = outcomesOf(progress);
  const totals = { matched: paths.length, unmatched: unmatched.reduce((sum, area) => sum + area.paths, 0) };
  for (const outcome of PATH_OUTCOMES) totals[outcome] = paths.filter((entry) => entry.outcome === outcome).length;
  return {
    schemaVersion: 1,
    source: { url: run.url, revision: run.revision, commit: run.commit, previousCommit: run.previousCommit },
    rules: run.rules, versions: { topics: run.topics, scanner: run.scanner }, nextFact, totals, paths, unmatched,
    evidenceNotFound: kindsNotFound(progress), ontology,
    searches: factsInOrder(progress).filter(({ reference }) => reference.names.length).map(({ id, reference }) => ({ fact: id, ...reference })),
    disagreements, changes,
  };
}
