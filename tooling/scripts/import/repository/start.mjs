import { TOPICS_VERSION } from "../lib/architecture-topics.mjs";
import { canonicalJson } from "../lib/canonical-json.mjs";
import { SCANNER_VERSION } from "../lib/content-scanner.mjs";
import { EVIDENCE_KINDS } from "../lib/evidence-kind.mjs";
import { loadKit } from "../lib/ontology-kit.mjs";
import { HelperError } from "./cli-support.mjs";
import { emptyRepositoryProgress, saveRepositoryProgress } from "./progress.mjs";
import { carryFactsForward, refreshNotes } from "./re-export.mjs";
import { resolveRepositorySelection } from "./selection.mjs";
import { openSource, removeClone } from "./source-reader.mjs";
import { createSourceTexts } from "./source-texts.mjs";

/** @typedef {import("../lib/group-config.mjs").GroupConfig} GroupConfig The group settings. */
/** @typedef {import("./progress.mjs").RepositoryProgress} RepositoryProgress The current export record. */

/**
 * Checks the effective selection against the open run before using its progress.
 * @param {GroupConfig} config Current settings.
 * @param {RepositoryProgress} progress Saved work.
 * @param {string|null} revision Explicit requested revision, if any.
 * @returns {string|null} A refusal with recovery steps, or null for matching settings.
 */
export function selectionDifference(config, progress, revision = null) {
  const { run } = progress;
  const repository = config.repository;
  const differences = [];
  if (run.url !== repository.url) differences.push("source address differs");
  if ((revision ?? repository.revision) !== run.revision &&
      !(revision === null && run.configuredRevision === repository.revision)) differences.push("revision differs");
  if (canonicalJson(run.rules) !== canonicalJson(repository.paths)) differences.push("path rules differ");
  if (!differences.length) return null;
  return differences.join(", ") + ". Restore the original settings to finish the run or use abandon before starting another.";
}

/**
 * The parser for Turtle. It is the group's own copy of the kit, so nothing from the source runs.
 * @param {string} cwd The group checkout.
 * @returns {Promise<Function>} The kit's parseTurtle.
 * @throws {HelperError} When the kit is not there or cannot be loaded.
 */
export async function kitParser(cwd) {
  const kit = await loadKit(cwd).catch(() => null);
  if (typeof kit?.parseTurtle !== "function") {
    throw new HelperError("The source has an InternalOntology, and this repository's ontology kit, scripts/owl-ontology.mjs, is missing or could not be loaded. Install the kit, then start again.");
  }
  return kit.parseTurtle;
}

/** What a new run is (B32, B61, B62): the first export; one for corrections and confirmations only, when the commit, the rules and the secret rules are the published ones; or a re-export. */
function kindOf({ previous, commit, rules }) {
  if (!previous) return "first";
  const { source, rules: published, versions } = previous.manifest;
  return source.commit === commit && canonicalJson(published) === canonicalJson(rules) && versions.scanner === SCANNER_VERSION ? "correction" : "re-export";
}

/**
 * Starts a run, or carries on an unfinished one (B12, B22).
 * - No open run: resolve the revision, then the selection, carry the published facts forward when there are any (B32), and save the new run.
 * - An open run with the same address, revision name and rules: keep its commit and everything recorded.
 * - An open run with different ones: refuse, naming what differs and the two ways on, finishing it or abandon.
 * @param {{cwd: string, config: GroupConfig, env: object, revision: string|null, progress: RepositoryProgress, published?: import("./group-repository.mjs").Published|null, at?: string|null, change?: (record: RepositoryProgress, reader: import("./source-reader.mjs").SourceReader) => Promise<object>}} input Context; revision overrides the configured one, and published is what the group's default branch holds (default nothing). at starts the run at that commit, whatever the revision points to now, and change is applied to the new record before it is saved (B61).
 * @returns {Promise<{refused: string} | {started: boolean, progress: RepositoryProgress, carried: {superseded: string[], toRead: string[], withheld: {place: string, rule: string}[], notes: {fact: string, found: boolean}[], kinds: {fact: string, from: string, to: string}[]}|null, changed?: object, earlierCommitGone?: boolean}>} started is false when a run was carried on. carried says what the re-export found, and is null for a first export and for a run that was carried on. changed is what change returned; when that is a refusal, so is the result, and nothing is saved. earlierCommitGone says whether the approved commit could not be read (B40).
 */
export async function startRun(input) {
  const { cwd, config, env, progress, published = null } = input;
  const previous = published?.extract ?? null;
  const { url, paths: rules } = config.repository;
  const revision = input.revision ?? config.repository.revision;
  const open = progress.run?.status === "open";
  let keep = false;
  try {
    if (open) {
      const refused = selectionDifference(config, progress, input.revision);
      if (refused) return { refused };
    } else if (previous && previous.manifest.source.url !== url) {
      return { refused: "The approved export is of another address, and a group's source repository cannot change. Restore repository.url in confluence-import.json, then start again." };
    }
    const reader = await openSource({ cwd, url, env, fresh: true });
    if (open) {
      if (!await reader.has(progress.run.commit)) return { refused: "The pinned commit is unavailable. Restore it to finish the run or use abandon." };
      keep = true;
      return { started: false, progress, carried: null };
    }
    if (input.at && !await reader.has(input.at)) return { refused: `The approved commit ${input.at} can no longer be read from the source. Run start, which begins an export at the commit that is there now, and repeat this in that run.` };
    const commit = input.at ?? await reader.resolve(revision);
    if (!commit) return { refused: revision + " is not a branch, tag or commit" };
    const selection = await resolveRepositorySelection({ reader, commit, rules, parseTurtle: () => kitParser(cwd) });
    if (selection.refused) return selection;
    const record = { ...emptyRepositoryProgress(), ...selection };
    record.run = {
      kind: kindOf({ previous, commit, rules }), status: "open", url, revision, commit, previousCommit: previous?.manifest.source.commit ?? null, rules,
      scanner: SCANNER_VERSION, topics: TOPICS_VERSION,
    };
    // A session started with --revision can resume without repeating the option.
    if (revision !== config.repository.revision) record.run.configuredRevision = config.repository.revision;
    let carried = null;
    if (previous) {
      record.run.previousExtract = published.tree;
      carried = await carryFactsForward({ progress: record, previous, reader });
      // At the same commit, with the same rules, every search would give the same answer.
      const same = record.run.kind === "correction";
      Object.assign(carried, same ? { notes: [], kinds: [] } : await refreshNotes({ progress: record, previous, texts: createSourceTexts({ reader, progress: record }) }));
    }
    const changed = input.change ? await input.change(record, reader) : undefined;
    if (changed?.refused) return changed;
    saveRepositoryProgress(cwd, record);
    keep = true;
    return { started: true, progress: record, carried, changed, earlierCommitGone: record.run.earlierCommitGone === true };
  } finally {
    if (!keep) removeClone(cwd);
  }
}

/**
 * Counts a run's paths by state, for reports: matched, readable, read, excluded, unsupported, failed and unmatched. A run that follows an approved export also counts unchanged, the paths that need no reading.
 * @param {RepositoryProgress} progress The record.
 * @returns {Record<string, number>} The counts.
 */
export function runCounts(progress) {
  const counts = { matched: 0, readable: 0, read: 0, excluded: 0, unsupported: 0, failed: 0, unmatched: 0 };
  if (progress.run?.previousCommit) counts.unchanged = 0;
  for (const state of Object.values(progress.paths)) {
    counts.matched++;
    if (state.parts > 0) {
      counts.readable++;
      if (state.partsRead.length === state.parts) counts.read++;
    } else if (["excluded", "unsupported", "failed"].includes(state.outcome)) counts[state.outcome]++;
    else if (state.unchangedParts) counts.unchanged++;
  }
  for (const area of progress.unmatched) counts.unmatched += area.paths;
  return counts;
}

/**
 * The kinds of evidence that no readable path has (B50). A source may lack any of them.
 * @param {RepositoryProgress} progress The record.
 * @returns {string[]} EvidenceKind values, best first.
 */
export function kindsNotFound(progress) {
  const found = new Set(Object.values(progress.paths).map(({ evidenceKind }) => evidenceKind));
  return EVIDENCE_KINDS.filter((kind) => !found.has(kind));
}
