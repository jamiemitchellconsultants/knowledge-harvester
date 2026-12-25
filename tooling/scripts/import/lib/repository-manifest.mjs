// The ExportManifest of a repository export (C20, ADR 0011). Its shape is closed at every level (B47), and its
// accounting can be checked without the source (B17).
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "./canonical-json.mjs";
import { EVIDENCE_KINDS } from "./evidence-kind.mjs";
import { pathRuleProblems } from "./group-config.mjs";
import { applyRules } from "./path-rules.mjs";
import { displayField } from "./safe-text.mjs";

/** @typedef {import("./group-config.mjs").PathRule} PathRule A configured selection rule. */
/**
 * @typedef {object} ManifestPath One matched path.
 * @property {string} path The path.
 * @property {"exported"|"unused"|"failed"|"excluded"|"unsupported"} outcome Its ManifestOutcome.
 * @property {string|null} reason Required for every outcome but exported.
 * @property {string|null} contentId Git's blob id, or null for a submodule.
 * @property {number|null} lines Its line count, or null when it was not read.
 * @property {string|null} evidenceKind Its EvidenceKind, or null when it was not read.
 * @property {string|null} encoding The encoding used, or null when it was not read.
 * @property {string|null} decisionStatus For a decision record, its status in lower case ("unknown" when it states none); otherwise null.
 * @property {{date: string, certainty: "known"|"no-later-than"}|null} lastChanged When it last changed, or null when unknown.
 * @property {string|null} renamedFrom Its path at the previous export's commit, when Git found a rename; otherwise null.
 */
/**
 * @typedef {object} ChangeEntry One entry of the change list (ADR 0014).
 * @property {"fact"|"gap"} kind What changed.
 * @property {string} id The fact's id, or the gap's topic.
 * @property {"added"|"superseded"|"confirmed"|"note"|"evidence-kind"|"updated"|"removed"} change What happened to it. "updated" is only for a gap.
 * @property {string|null} cause An EvidenceChange value for "superseded" and for withheld text; otherwise null.
 * @property {string|null} reason Why, in words; required with a cause.
 * @property {string|null} from The old value of a note or EvidenceKind; otherwise null.
 * @property {string|null} to The new value of a note or EvidenceKind, or the confirmation link; otherwise null.
 * @property {string[]} replacements Ids of facts that replace a superseded one.
 */
/**
 * @typedef {object} RepositoryManifest content/_repository/manifest.json.
 * @property {1} schemaVersion Format version.
 * @property {{url: string, revision: string, commit: string, previousCommit: string|null}} source Where the export read from, and the commit of the export it followed.
 * @property {PathRule[]} rules The path rules used.
 * @property {{topics: number, scanner: number}} versions Versions of the topic list and the secret rules.
 * @property {number} nextFact The next free fact number; it never goes down.
 * @property {{matched: number, exported: number, unused: number, failed: number, excluded: number, unsupported: number, unmatched: number}} totals Totals.
 * @property {ManifestPath[]} paths Every matched path, in path order.
 * @property {{area: string, paths: number}[]} unmatched Paths no rule matched, by top-level area; "." is the root folder.
 * @property {string[]} evidenceNotFound EvidenceKind values no read path has.
 * @property {{path: string, namespace: string, terms: {name: string, definitionHash: string}[]}|null} ontology The source's InternalOntology, or null.
 * @property {{fact: string, names: string[], found: boolean}[]} searches The reference search behind each note.
 * @property {{facts: string[], summary: string}[]} disagreements Evidence that disagrees (B19).
 * @property {ChangeEntry[]} changes What this run changed.
 */

/** The folder everything from a repository export is in, and its ExportManifest. */
export const EXTRACT_FOLDER = "content/_repository";
export const REPOSITORY_MANIFEST_PATH = "content/_repository/manifest.json";
/** Where a source keeps its InternalOntology unless its ontology.config.json names another place. */
export const DEFAULT_ONTOLOGY_PATH = "docs/ontology.ttl";
/** The ManifestOutcome values a path can have, in the order that totals and reports use. */
export const PATH_OUTCOMES = ["exported", "unused", "failed", "excluded", "unsupported"];

// Each check takes a value and its place, and throws when the value does not fit.
const check = (expected, valid) => (value, place) => {
  if (!valid(value)) throw new Error(`${place} must be ${expected}`);
};
const matching = (expected, pattern) => check(expected, (value) => typeof value === "string" && pattern.test(value));
const text = check("text", (value) => typeof value === "string" && value.trim() !== "");
const name = check("a name", (value) => typeof value === "string" && value !== "");
const count = check("a whole number", (value) => Number.isSafeInteger(value) && value >= 0);
const positive = check("a whole number from 1", (value) => Number.isSafeInteger(value) && value > 0);
const yesOrNo = check("true or false", (value) => typeof value === "boolean");
const oneOf = (values) => check(`one of ${values.join(", ")}`, (value) => values.includes(value));
const orNull = (inner) => (value, place) => {
  if (value !== null) inner(value, place);
};
const listOf = (inner) => (value, place) => {
  if (!Array.isArray(value)) throw new Error(`${place} must be a list`);
  value.forEach((item, index) => inner(item, `${place}[${index}]`));
};
const record = (fields) => (value, place) => {
  const at = (name) => (place ? `${place}.${name}` : name);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${place || "the manifest"} must be an object`);
  const unknown = Object.keys(value).find((name) => !Object.hasOwn(fields, name));
  if (unknown !== undefined) throw new Error(`unknown field ${at(displayField(unknown))}`);
  for (const [name, inner] of Object.entries(fields)) {
    if (!Object.hasOwn(value, name)) throw new Error(`${at(name)} is missing`);
    inner(value[name], at(name));
  }
};

const objectId = matching("a full Git object id", /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const factId = matching("a fact id, such as F1", /^F[1-9]\d*$/);
const kind = oneOf(EVIDENCE_KINDS);

function pathRule(value, place) {
  const [problem] = pathRuleProblems(value, place);
  if (problem) throw new Error(problem);
  if ("exclude" in value) text(value.reason, `${place}.reason`);
}

const manifestShape = record({
  schemaVersion: check("1", (value) => value === 1),
  source: record({ url: text, revision: text, commit: objectId, previousCommit: orNull(objectId) }),
  rules: listOf(pathRule),
  versions: record({ topics: positive, scanner: count }),
  nextFact: positive,
  totals: record({ matched: count, ...Object.fromEntries(PATH_OUTCOMES.map((outcome) => [outcome, count])), unmatched: count }),
  paths: listOf(record({
    path: name, outcome: oneOf(PATH_OUTCOMES), reason: orNull(text), contentId: orNull(objectId), lines: orNull(count),
    evidenceKind: orNull(kind), encoding: orNull(text), decisionStatus: orNull(matching("a word in lower case", /^[a-z\d_]*$/)),
    lastChanged: orNull(record({ date: matching("a date", /^\d{4}-\d\d-\d\d$/), certainty: oneOf(["known", "no-later-than"]) })),
    renamedFrom: orNull(name),
  })),
  unmatched: listOf(record({ area: name, paths: positive })),
  evidenceNotFound: listOf(kind),
  ontology: orNull(record({ path: name, namespace: text, terms: listOf(record({ name: text, definitionHash: matching("a SHA-256 hash", /^[0-9a-f]{64}$/) })) })),
  searches: listOf(record({ fact: factId, names: listOf(text), found: yesOrNo })),
  disagreements: listOf(record({ facts: listOf(factId), summary: text })),
  changes: listOf(record({
    kind: oneOf(["fact", "gap"]), id: text, change: oneOf(["added", "superseded", "confirmed", "note", "evidence-kind", "updated", "removed"]),
    cause: orNull(oneOf(["lines-changed", "path-left", "corrected", "withheld", "source-term-changed"])), reason: orNull(text), from: orNull(text), to: orNull(text), replacements: listOf(factId),
  })),
});

/**
 * Serialises a manifest as canonical JSON.
 * @param {RepositoryManifest} manifest The manifest.
 * @returns {string} The text.
 */
export function serializeRepositoryManifest(manifest) {
  return canonicalJson(manifest);
}

/**
 * Parses a manifest. The format is closed at every level (B47).
 * @param {string} text The file.
 * @returns {RepositoryManifest} The manifest.
 * @throws {Error} For text that is not JSON, a missing or unknown field (named with its place, such as paths[3].rating), or a value of the wrong type. The message holds no value from the file.
 */
export function parseRepositoryManifest(text) {
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    throw new Error("it is not JSON");
  }
  manifestShape(manifest, "");
  return manifest;
}

const plural = (number, one, many) => `${number} ${number === 1 ? one : many}`;

function pathProblems(entry, { division = false } = {}) {
  const { outcome, reason } = entry, name = displayField(entry.path);
  const read = outcome === "exported" || outcome === "unused";
  const problems = [];
  if (outcome !== "exported" && reason === null) problems.push(`${name} is ${outcome} but has no reason`);
  if (outcome === "exported" && reason !== null) problems.push(`${name} is exported but has a reason`);
  if (!read) return problems;
  for (const [field, words] of [["lines", "line count"], ["evidenceKind", "evidence kind"], ...(division ? [] : [["encoding", "encoding"]]), ["contentId", "content id"]]) {
    if (entry[field] === null) problems.push(`${name} is ${outcome} but has no ${words}`);
  }
  return problems;
}

// The export reads the source's InternalOntology whatever the rules say (B42), and a suspected secret excludes a path that they include (B28).
function ruleProblems({ path, outcome, reason }, { rules, ontology }) {
  if (outcome === "failed" || path === ontology?.path) return [];
  const name = displayField(path), selection = applyRules(rules, path);
  if (outcome === "excluded") {
    if (reason?.startsWith("a secret was suspected (") || reason === null) return [];
    if (!selection.excluded) return [`${name} is excluded, but no path rule excludes it`];
    return selection.excluded === reason ? [] : [`${name} is excluded, but not with a path rule's reason`];
  }
  if (!selection.matched) return [`${name} is listed, but no path rule matches it`];
  return selection.excluded ? [`${name} is ${outcome}, but a path rule excludes it`] : [];
}

/** What a division extract may not have (ADR 0017, B66): path rules, unmatched areas, outcomes other than exported, unused and excluded, and an excluded path with an EvidenceKind or an encoding. */
function divisionProblems({ rules, unmatched, paths }) {
  const problems = [];
  if (rules.length) problems.push("a division extract has no path rules");
  if (unmatched.length) problems.push("a division extract has no unmatched areas");
  for (const { path, outcome, evidenceKind, encoding } of paths) {
    if (!["exported", "unused", "excluded"].includes(outcome)) problems.push(`${displayField(path)} is ${outcome}, but a division extract records only exported, unused and excluded paths`);
    if (outcome === "excluded" && (evidenceKind !== null || encoding !== null)) problems.push(`${displayField(path)} is excluded, so it has no evidence kind or encoding`);
  }
  return problems;
}

/** Whether a name comes before the one that it follows. */
const outOfOrder = (names) => names.some((name, index) => index > 0 && name < names[index - 1]);

/**
 * Checks the accounting (B13, B53): paths sorted and unique; each outcome known; a reason for every outcome but exported; a reviewed line count, kind, encoding and content id for exported and unused; totals that equal the entries; unmatched areas that add up; evidenceNotFound that agrees with the paths; an ontology path that is in the paths; a topic version that is positive, and a scanner version of 0 or more, since 0 marks the reduced rules of an acceptance run; and nextFact of at least 1. It also checks that the outcomes fit the path rules, and that an InternalOntology in the usual place that was read is recorded.
 * With accounting "division" (plan decision, ADR 0017): an exported or unused path needs a line count, kind and content id but no encoding; the rules and unmatched areas must be empty; outcomes are only exported, unused and excluded, and excluded needs a reason and has no EvidenceKind (B66); and no path is checked against path rules.
 * @param {RepositoryManifest} manifest The manifest, as parseRepositoryManifest accepts it, which has already checked each outcome, version and number.
 * @param {{accounting?: "repository"|"division"}} [options] Which accounting applies; default "repository".
 * @returns {string[]} Problems; empty when it adds up.
 */
export function validateRepositoryManifest(manifest, { accounting = "repository" } = {}) {
  const { paths, totals, unmatched, evidenceNotFound, ontology } = manifest;
  const names = paths.map(({ path }) => path), areas = unmatched.map(({ area }) => area);
  const problems = [];
  if (outOfOrder(names)) problems.push("the paths are not in order");
  const seen = new Set(), repeated = new Set();
  for (const name of names) (seen.has(name) ? repeated : seen).add(name);
  for (const name of repeated) problems.push(`${displayField(name)} appears more than once`);
  const division = accounting === "division";
  problems.push(...paths.flatMap((entry) => pathProblems(entry, { division })), ...(division ? divisionProblems(manifest) : paths.flatMap((entry) => ruleProblems(entry, manifest))));
  if (totals.matched !== paths.length) problems.push(`totals.matched is ${totals.matched}, but ${plural(paths.length, "path is", "paths are")} listed`);
  for (const outcome of PATH_OUTCOMES) {
    const listed = paths.filter((entry) => entry.outcome === outcome).length;
    if (totals[outcome] !== listed) problems.push(`totals.${outcome} is ${totals[outcome]}, but ${plural(listed, "path is", "paths are")} ${outcome}`);
  }
  if (outOfOrder(areas) || new Set(areas).size !== areas.length) problems.push("the unmatched areas are not in order, or one appears more than once");
  const outside = unmatched.reduce((sum, area) => sum + area.paths, 0);
  if (totals.unmatched !== outside) problems.push(`totals.unmatched is ${totals.unmatched}, but the areas add up to ${outside}`);
  const found = new Set(paths.map(({ evidenceKind }) => evidenceKind));
  const notFound = EVIDENCE_KINDS.filter((each) => !found.has(each));
  if (evidenceNotFound.join() !== notFound.join()) problems.push(`evidenceNotFound is ${evidenceNotFound.join(", ") || "empty"}, but the kinds no path has are ${notFound.join(", ") || "none"}`);
  if (ontology && !seen.has(ontology.path)) problems.push(`the ontology's path ${displayField(ontology.path)} is not listed`);
  const origin = ontology && paths.find(({ path }) => path === ontology.path);
  if (origin && !["exported", "unused"].includes(origin.outcome)) problems.push(`the ontology's path ${displayField(origin.path)} is ${origin.outcome}, so no ontology can come from it`);
  if (!ontology && paths.some(({ path, outcome }) => path === DEFAULT_ONTOLOGY_PATH && ["exported", "unused"].includes(outcome))) {
    problems.push(`${DEFAULT_ONTOLOGY_PATH} was read, but the manifest records no ontology from it`);
  }
  return problems;
}

/**
 * Removes everything in a checkout's content/ folder except the repository extract (C5).
 * @param {string} cwd The checkout.
 * @returns {void}
 */
export function clearConfluenceContent(cwd) {
  const [content, extract] = EXTRACT_FOLDER.split("/");
  let names;
  try {
    names = readdirSync(join(cwd, content));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for (const name of names) if (name !== extract) rmSync(join(cwd, content, name), { recursive: true, force: true });
}
