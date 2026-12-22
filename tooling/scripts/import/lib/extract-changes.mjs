// What differs between two repository exports (ADR 0014). The helper writes the change list with this, and the gate
// checks it with the same functions, from the pages and manifests alone.
import { ARCHITECTURE_TOPICS } from "./architecture-topics.mjs";
import { canonicalJson } from "./canonical-json.mjs";
import { bestKind } from "./evidence-kind.mjs";
import { WITHHELD_NOTICE } from "./extract-page.mjs";
import { recordedName } from "./extraction-records.mjs";
import { applyRules } from "./path-rules.mjs";

/** @typedef {import("./extract-page.mjs").FactData} FactData One ExtractedFact. */
/** @typedef {import("./extract-page.mjs").GapData} GapData One KnowledgeGap. */
/** @typedef {import("./extract-store.mjs").ExtractData} ExtractData Everything in content/_repository/ at one revision. */
/** @typedef {import("./repository-manifest.mjs").ChangeEntry} ChangeEntry One entry of the change list. */
/** @typedef {import("./repository-manifest.mjs").ManifestPath} ManifestPath One matched path. */
/** @typedef {import("./repository-manifest.mjs").RepositoryManifest} RepositoryManifest The ExportManifest of a repository export. */

/**
 * Orders facts, or anything else with a fact's id, by the number in it.
 * @param {{id: string}} a One.
 * @param {{id: string}} b Another.
 * @returns {number} Negative when a comes first.
 */
export const byFactNumber = (a, b) => a.id.slice(1) - b.id.slice(1);

const entryFor = (kind, id, change, extra) => ({ kind, id, change, cause: null, reason: null, from: null, to: null, replacements: [], ...extra });
const kindOf = ({ citations }) => bestKind(citations.map(({ evidenceKind }) => evidenceKind));

/**
 * A fact's reference note in words, as a change entry shows it.
 * @param {FactData["reference"]} reference The reference.
 * @returns {"found"|"not found"|"not searched"} The words.
 */
export function noteOf({ names, found }) {
  if (!names.length) return "not searched";
  return found ? "found" : "not found";
}

/**
 * The names that a fact was searched by and is not any more. Only a suspected secret takes one away (B69).
 * @param {FactData} before The published fact.
 * @param {FactData} after The new one.
 * @returns {string[]} The names.
 */
export const namesLost = (before, after) => before.reference.names.filter((name) => !after.reference.names.includes(name));

function factChanges(before, after) {
  const { id, superseded } = after;
  if (!before) return [entryFor("fact", id, "added")];
  const entries = [];
  if (superseded && canonicalJson(superseded) !== canonicalJson(before.superseded)) entries.push(entryFor("fact", id, "superseded", structuredClone(superseded)));
  if (after.confirmation !== before.confirmation) entries.push(entryFor("fact", id, "confirmed", { to: after.confirmation, ...(after.confirmation === null ? { cause: "withheld", reason: "a secret was suspected in the link to its record" } : {}) }));
  const from = noteOf(before.reference), to = noteOf(after.reference);
  const lost = namesLost(before, after).length ? { cause: "withheld", reason: "a secret was suspected in a name it was searched by" } : {};
  if (from !== to || lost.cause) entries.push(entryFor("fact", id, "note", { from, to, ...lost }));
  if (kindOf(before) !== kindOf(after)) entries.push(entryFor("fact", id, "evidence-kind", { from: kindOf(before), to: kindOf(after) }));
  return entries;
}

function gapChanges(topic, before, after) {
  if (!before || !after) return before === after ? [] : [entryFor("gap", topic, before ? "removed" : "added")];
  if (before.examined === after.examined) return [];
  return [entryFor("gap", topic, "updated", after.examined === WITHHELD_NOTICE ? { cause: "withheld", reason: "a secret was suspected" } : {})];
}

/**
 * Every change between two extracts (ADR 0014), worked out only from their facts and gaps, so that the helper writes the list and the gate checks it with the same function. New citations and last-changed dates give no entry.
 * Entries come in this order: facts by number, then gaps in topic order; for one fact: added; superseded, also when what is said about an already superseded fact changes, because it was withheld or gained a replacement; confirmed, with the cause withheld when its link went; note, with the cause withheld when a name went; evidence-kind; removed. A changed gap is "updated", with the cause withheld when its new text is WITHHELD_NOTICE.
 * @param {{facts: Map<string, FactData>, gaps: Map<string, GapData>}|null} before The published extract, or null for a first export.
 * @param {{facts: Map<string, FactData>, gaps: Map<string, GapData>}} after The new one.
 * @returns {ChangeEntry[]} The entries.
 */
export function listChanges(before, after) {
  const old = before ?? { facts: new Map(), gaps: new Map() };
  const ids = [...new Set([...old.facts.keys(), ...after.facts.keys()])].map((id) => ({ id })).sort(byFactNumber);
  return [
    ...ids.flatMap(({ id }) => (after.facts.has(id) ? factChanges(old.facts.get(id), after.facts.get(id)) : [entryFor("fact", id, "removed")])),
    ...ARCHITECTURE_TOPICS.flatMap(({ id }) => gapChanges(id, old.gaps.get(id), after.gaps.get(id))),
  ];
}

/**
 * The facts that an extraction record's accepted terms or claims rest on.
 * @param {object|null} progress A Vocabulary or Graph record.
 * @returns {Map<string, string[]>} Fact id to the names of what rests on it.
 */
export function factsInUse(progress) {
  const uses = new Map();
  for (const item of Object.values(progress?.accepted ?? {})) {
    const name = recordedName(item);
    for (const { fact } of [...(item.supportingPages ?? []), ...(item.citations ?? [])]) {
      if (fact && !uses.get(fact)?.includes(name)) uses.set(fact, [...(uses.get(fact) ?? []), name]);
    }
  }
  return uses;
}

/**
 * The published facts that can go (B36): those already superseded in the published extract that no accepted term or claim rests on.
 * @param {{before: ExtractData, progresses: object[]}} input The published extract, and the Vocabulary and Graph records on the default branch.
 * @returns {string[]} Fact ids.
 */
export function removableFacts({ before, progresses }) {
  const used = progresses.map(factsInUse);
  return [...before.facts.values()].filter(({ id, superseded }) => superseded && !used.some((uses) => uses.has(id))).sort(byFactNumber).map(({ id }) => id);
}

const inExtract = ({ outcome }) => outcome === "exported" || outcome === "unused";
const takes = (rules, path) => {
  const { matched, excluded } = applyRules(rules, path);
  return matched && !excluded;
};

/** What happened to a path that the new manifest lists, or null. */
function pathChange(entry, earlier, { before, after }) {
  const { path } = entry, from = earlier && earlier.path !== path ? earlier.path : null;
  const took = takes(before.rules, path), takesNow = takes(after.rules, path);
  if (!earlier) {
    if (took || path === after.ontology?.path) return { change: "added", from };
    return takesNow ? { change: "entered", from } : null;
  }
  const isOntology = [before, after].some(({ ontology }) => ontology?.path === path);
  if (!isOntology && took && !takesNow) return { change: "left", from };
  if (!isOntology && !took && takesNow && !takes(before.rules, earlier.path)) return { change: "entered", from };
  if (from !== null) return { change: "renamed", from };
  if (entry.contentId !== earlier.contentId) return { change: "changed", from };
  // The same content is read or not read now, because of an encoding that a rule names or newer rules for secrets.
  return inExtract(entry) === inExtract(earlier) ? null : { change: inExtract(entry) ? "entered" : "left", from };
}

/**
 * How the paths differ between two manifests (B32, B38).
 * @param {RepositoryManifest} before The published manifest.
 * @param {RepositoryManifest} after The new one.
 * @returns {{path: string, change: "added"|"changed"|"renamed"|"removed"|"entered"|"left", from: string|null}[]} In path order. "entered" and "left" are the paths that a rule change caused: the earlier rules do not match a new path, or the later rules leave out or no longer match an earlier one. Newer rules for suspected secrets can also make a path leave.
 */
export function listPathChanges(before, after) {
  const earlier = new Map(before.paths.map((entry) => [entry.path, entry]));
  const changes = [], seen = new Set();
  for (const entry of after.paths) {
    const old = earlier.get(entry.renamedFrom) ?? earlier.get(entry.path);
    if (old) seen.add(old.path);
    const change = pathChange(entry, old, { before, after });
    if (change) changes.push({ path: entry.path, ...change });
  }
  for (const { path } of before.paths) {
    if (seen.has(path)) continue;
    const took = takes(before.rules, path), matches = applyRules(after.rules, path).matched;
    if (matches || path === before.ontology?.path) changes.push({ path, change: "removed", from: null });
    else if (took) changes.push({ path, change: "left", from: null });
  }
  return changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
