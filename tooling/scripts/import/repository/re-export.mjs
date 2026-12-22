// Starting a run from what is published (B32, B34, B35, B64, ADR 0014).
import { canonicalJson } from "../lib/canonical-json.mjs";
import { decideFact } from "../lib/evidence-carrier.mjs";
import { byFactNumber } from "../lib/extract-changes.mjs";
import { applyRules } from "../lib/path-rules.mjs";
import { compareCommits } from "./compare.mjs";
import { supersedeFact, withholdSuspected } from "./corrections.mjs";
import { factKind, noteReferences, tidyRecord } from "./facts.mjs";

/** @typedef {import("./progress.mjs").RepositoryProgress} RepositoryProgress The saved export. */
/** @typedef {import("./progress.mjs").WorkingFact} WorkingFact A fact during a run. */
/** @typedef {import("./source-reader.mjs").SourceReader} SourceReader The only way to the source's contents. */
/** @typedef {import("./source-reader.mjs").TreeEntry} TreeEntry One entry of the tree at a commit. */
/** @typedef {import("../lib/extract-store.mjs").ExtractData} ExtractData Everything in content/_repository/ at one revision. */
/** @typedef {import("../lib/repository-manifest.mjs").RepositoryManifest} RepositoryManifest The published accounting. */

const inExtract = ({ outcome }) => outcome === "exported" || outcome === "unused";

/** Marks the paths whose content the approved export already read, so that the model is not given them again (B32). */
function skipUnchanged(progress, published) {
  for (const state of Object.values(progress.paths)) {
    const earlier = published.get(state.renamedFrom ?? state.path);
    if (state.outcome !== null || !earlier || !inExtract(earlier)) continue;
    if (earlier.contentId !== state.contentId || earlier.encoding !== state.encoding) continue;
    Object.assign(state, { unchangedParts: state.parts, parts: 0 });
    if (earlier.outcome === "unused") state.unusedReason = earlier.reason;
  }
}

/**
 * The published facts as a run holds them.
 * @param {ExtractData} previous The published extract.
 * @returns {Record<string, WorkingFact>} Each fact by its id, accepted and published.
 */
export function publishedFacts({ facts }) {
  return Object.fromEntries([...facts.values()].sort(byFactNumber).map((fact) => [fact.id, { ...structuredClone(fact), status: "accepted", published: true, aboutDecision: false, replaces: [] }]));
}

/** Takes over what is published as it is. */
function takeOver(progress, previous) {
  const { manifest, gaps } = previous;
  progress.nextFact = manifest.nextFact;
  Object.assign(progress.facts, publishedFacts(previous));
  progress.gaps = Object.fromEntries(structuredClone([...gaps]));
  progress.disagreements = structuredClone(manifest.disagreements);
}

/**
 * What it means that the approved commit is gone, for the stage report and the pull request body (B40).
 * @param {string} commit The approved export's commit.
 * @returns {string} The words.
 */
export const commitGoneNote = (commit) => `The approved commit ${commit} can no longer be read from the source, so every fact on a changed path counts as changed, and links to that commit no longer work.`;

const isFile = (entry) => entry?.mode.startsWith("100") ?? false;

/**
 * A comparison for when the earlier commit cannot be read (B40). It has the shape compareCommits returns, from content ids alone.
 * - A path with the same content id is unchanged.
 * - A path that is gone has a new name when exactly one new path has its content id and no other earlier path had.
 * - Lines on any other path count as changed.
 * @param {{before: RepositoryManifest, entries: TreeEntry[]}} input The published manifest and the tree at the new commit.
 * @returns {{pathNow: (path: string) => string|null, where: (path: string, lines: [number, number]) => Promise<{path: string, lines: [number, number]}|null>}} The comparison.
 */
export function compareByContent({ before, entries }) {
  const old = new Map(before.paths.map((entry) => [entry.path, entry])), now = new Map(entries.map((entry) => [entry.path, entry]));
  const earlier = Map.groupBy(before.paths, ({ contentId }) => contentId);
  const added = Map.groupBy(entries.filter((entry) => !old.has(entry.path) && isFile(entry)), ({ contentId }) => contentId);
  const idOf = (path) => old.get(path)?.contentId ?? null;

  function pathNow(path) {
    if (now.has(path)) return path;
    const id = idOf(path), names = added.get(id) ?? [];
    return id !== null && names.length === 1 && earlier.get(id).length === 1 ? names[0].path : null;
  }
  async function where(path, lines) {
    const name = pathNow(path), entry = now.get(name);
    return name !== null && isFile(entry) && entry.contentId === idOf(path) ? { path: name, lines } : null;
  }
  return { pathNow, where };
}

/**
 * Fills a new run from the published extract (B32, B64).
 * 1. Each published fact, gap and disagreement is taken over, with published true, and nextFact continues. Text that matches a rule for suspected secrets now is withheld first, so that it cannot stop the export (B69).
 * 2. decideFact is applied to each fact. A superseded one gets its cause and reason and keeps its earlier citation; a withheld one also has WITHHELD_NOTICE as its statement.
 * 3. A path needs reading only when its content differs from the one the published manifest records for it (under its earlier name after a rename), when that manifest did not read it, or when its encoding changed. Every other readable path gets parts 0 and, when it was unused, its earlier reason.
 * 4. renamedFrom is set from Git's renames. When the approved commit is gone, all this goes by the content ids in the published manifest (B40), and the run says so.
 * 5. A gap whose topic has a current fact goes. A disagreement with a superseded fact goes.
 * @param {{progress: RepositoryProgress, previous: ExtractData, reader: SourceReader}} input The new run, after the selection is resolved; the published extract; and the reader.
 * @returns {Promise<{superseded: string[], toRead: string[], withheld: {place: string, rule: string}[]}>} The facts superseded now, the paths to read, and what was withheld.
 */
export async function carryFactsForward({ progress, previous, reader }) {
  const { manifest } = previous, from = manifest.source.commit, { commit: to, rules } = progress.run;
  const gone = !await reader.has(from);
  if (gone) progress.run.earlierCommitGone = true;
  const { pathNow, where } = gone ? compareByContent({ before: manifest, entries: await reader.tree(to) })
    : await compareCommits({ reader, from, to, encodingOf: (path) => applyRules(rules, path).encoding ?? null });
  const stateOf = (path) => (Object.hasOwn(progress.paths, path) ? progress.paths[path] : null);
  for (const { path } of manifest.paths) {
    const now = pathNow(path), state = now === path || now === null ? null : stateOf(now);
    if (state) state.renamedFrom = path;
  }
  skipUnchanged(progress, new Map(manifest.paths.map((entry) => [entry.path, entry])));

  takeOver(progress, previous);
  const withheld = withholdSuspected(progress);

  const superseded = [];
  for (const fact of Object.values(progress.facts)) {
    const places = fact.superseded ? [] : await Promise.all(fact.citations.map(({ path, lines }) => where(path, lines)));
    const decision = decideFact({ fact, suspected: null, correction: null, pathNow, stateOf, places, commit: to });
    if (decision.kind === "superseded") supersedeFact(fact, { cause: decision.cause, reason: decision.reason, replacements: [] });
    // At the same commit a citation can still gain the date of its last change (B55).
    if (decision.kind === "stays" && canonicalJson(decision.citations) !== canonicalJson(fact.citations)) fact.publishedCitations = fact.citations;
    if (decision.kind === "stays") fact.citations = decision.citations;
    if (fact.superseded?.cause !== previous.facts.get(fact.id).superseded?.cause) superseded.push(fact.id);
  }
  tidyRecord(progress);
  return { superseded, toRead: pathsToRead(progress), withheld };
}

/**
 * Repeats the recorded searches over the whole selection and updates what a staying fact says about the rest of the source (B63). It uses no model, and changes neither a statement nor a term.
 * @param {{progress: RepositoryProgress, previous: ExtractData, texts: {all: () => Promise<Map<string, string>>}}} input The record, after carryFactsForward, the published extract, and the texts.
 * @returns {Promise<{notes: {fact: string, found: boolean}[], kinds: {fact: string, from: string, to: string}[]}>} What changed.
 */
export async function refreshNotes({ progress, previous, texts }) {
  const notes = [], kinds = [];
  for (const fact of Object.values(progress.facts).filter(({ superseded }) => !superseded)) {
    const from = factKind(previous.facts.get(fact.id)), to = factKind(fact), before = fact.reference.found;
    if (from !== to) kinds.push({ fact: fact.id, from, to });
    await noteReferences(fact, { texts });
    if (fact.reference.found !== null && fact.reference.found !== before) notes.push({ fact: fact.id, found: fact.reference.found });
  }
  return { notes, kinds };
}

/**
 * The paths that the model still has to read.
 * @param {RepositoryProgress} progress The record.
 * @returns {string[]} Paths, in order.
 */
export function pathsToRead(progress) {
  return Object.keys(progress.paths).sort().filter((path) => progress.paths[path].partsRead.length < progress.paths[path].parts);
}
