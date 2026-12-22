import { topicOf } from "../lib/architecture-topics.mjs";
import { scanText } from "../lib/content-scanner.mjs";
import { bestKind, isDecisionRecord } from "../lib/evidence-kind.mjs";
import { displayField } from "./batches.mjs";
import { removeAnsweredGaps } from "./gaps.mjs";
import { findReferences, searchNames } from "./references.mjs";
import { splitParts } from "./selection.mjs";
import { copiedFrom } from "./source-texts.mjs";
import { quoted, textProblem } from "./wording.mjs";

/** @typedef {import("./progress.mjs").RepositoryProgress} RepositoryProgress The saved export. */
/** @typedef {import("./progress.mjs").WorkingFact} WorkingFact A fact during a run. */
/**
 * @typedef {{topic: string, statement: string, citations: {path: string, lines: [number, number]}[], names?: string[], aboutDecision?: boolean, replaces?: string[]}} FactInput
 * A drafted fact. names are the files, modules or things it describes, for the reference search; aboutDecision marks a fact about a decision rather than about what the system does now; replaces names the superseded published facts that it stands in for (B35, B61).
 */

// The statuses that B18 names. A record with no status, or another one, is ranked by its EvidenceKind alone.
const NOT_IN_FORCE = new Set(["proposed", "rejected", "deprecated", "superseded"]);

const even = (text) => text.trim().replace(/\s+/gu, " ");

/**
 * Whether a published fact already cites the lines of a path that has not changed since (B35, B64). They were read for the approved export, so a replacement may cite them without reading the path again.
 */
function citedBefore({ path, renamedFrom }, [first, last], { run, facts }) {
  const places = [[run.commit, path], [run.previousCommit, renamedFrom ?? path]];
  return Object.values(facts).some(({ published, citations }) => published && citations.some((citation) => (
    citation.lines[0] <= first && last <= citation.lines[1] && places.some(([commit, name]) => citation.commit === commit && citation.path === name))));
}

async function citationProblem(citation, { progress, texts }) {
  const path = citation?.path;
  if (typeof path !== "string" || !Object.hasOwn(progress.paths, path)) return quoted(path) + " is not in the selection";
  const state = progress.paths[path], name = displayField(path);
  if (state.outcome !== null) return `${name} cannot be read: ${displayField(state.reason)}`;
  const [first, last, ...rest] = Array.isArray(citation.lines) ? citation.lines : [];
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || rest.length || first < 1 || first > last) {
    return `${name} needs lines as [first, last]; what was given is not a line range`;
  }
  if (last > state.lines) return `${name} has ${state.lines} ${state.lines === 1 ? "line" : "lines"}`;
  if (state.unchangedParts && !state.parts) {
    return citedBefore(state, [first, last], progress) ? null : `${name} has not changed since the approved export and is not read again, so only lines that a published fact cites there can be cited`;
  }
  const given = new Set(state.partsRead);
  for (const open of progress.batch) if (open.path === path) given.add(open.part);
  const read = state.parts > 0 && splitParts(await texts.of(path))
    .every((part, index) => part.last < first || part.first > last || given.has(index + 1));
  return read ? null : `${name} lines ${first}–${last} have not been read; take them with next-batch first`;
}

// B18: a decision that is not in force is not evidence of what the system does now.
function decisionProblem({ statement, citations, aboutDecision }, progress) {
  const statuses = [...new Set(citations.map(({ path }) => progress.paths[path].decisionStatus))];
  if (!statuses.every((status) => NOT_IN_FORCE.has(status))) return null;
  if (aboutDecision !== true) {
    return `the only support is a ${statuses.join(" or ")} decision, which does not show what the system does now; cite other evidence, or state the decision itself and set aboutDecision`;
  }
  const missing = statuses.filter((status) => !new RegExp(`\\b${status}\\b`, "i").test(statement));
  return missing.length ? `the statement must say that the decision is ${missing.join(" and ")}` : null;
}

function namesProblem(names) {
  if (names === undefined) return null;
  if (!Array.isArray(names)) return "must be a list";
  for (const name of names) {
    const problem = textProblem(name, 200);
    if (problem) return problem;
    if (!searchNames(name.trim()).length) return `${quoted(name)} is too short to search for`;
  }
  return null;
}

function replacesProblem(replaces, { facts }) {
  if (replaces === undefined) return null;
  if (!Array.isArray(replaces)) return "must be a list";
  const wrong = replaces.find((id) => typeof id !== "string" || !Object.hasOwn(facts, id) || !facts[id].published || !facts[id].superseded);
  return wrong === undefined ? null : `${quoted(wrong)} is not a superseded published fact`;
}

// B54: code is published with a note on whether anything refers to it. Only a decision record can support a fact about a decision.
function needsNames({ citations, names, aboutDecision }, progress) {
  return !names?.length && citations.every(({ path }) => progress.paths[path].evidenceKind === "code")
    && !(aboutDecision === true && citations.some(({ path }) => isDecisionRecord(path)));
}

/**
 * Every problem with a drafted fact (B16, B18, B27, B28), each naming its field:
 * - topic: unknown;
 * - statement: empty, more than one line, longer than 600 characters, a suspected secret, or a repeat of three or more lines of any readable path;
 * - citations: none; a path that is not selected, not readable (with its reason) or whose cited lines the model has not read, unless the path is unchanged since the approved export and a published fact cites them; a range that is not 1 ≤ start ≤ end; or an end beyond the file's last line;
 * - names: not a list of single lines that can be searched for and hold no suspected secret; or none, when every citation's kind is code and the fact is not about a decision record;
 * - aboutDecision: every cited path is a decision record marked proposed, rejected, deprecated or superseded, and the fact is not marked aboutDecision, or its statement does not hold each record's status word;
 * - replaces: an id that is not a superseded published fact.
 * @param {FactInput} input The fact.
 * @param {{progress: RepositoryProgress, texts: ReturnType<typeof import("./source-texts.mjs").createSourceTexts>}} ctx The record and the texts.
 * @returns {Promise<string[]>} Problems; empty when the fact is sound.
 */
export async function factProblems(input, ctx) {
  const { topic, statement, citations, names } = input ?? {};
  const problems = [];
  const add = (field, problem) => { if (problem) problems.push(`${field}: ${problem}`); };
  if (!topicOf(topic)) add("topic", `${quoted(topic)} is not a topic`);
  const wording = textProblem(statement, 600);
  add("statement", wording);
  if (!Array.isArray(citations) || !citations.length) add("citations", "at least one is needed");
  else {
    const before = problems.length;
    for (const citation of citations) add("citations", await citationProblem(citation, ctx));
    if (problems.length === before) {
      if (!wording) add("aboutDecision", decisionProblem(input, ctx.progress));
      if (needsNames(input, ctx.progress)) add("names", "name at least one file, module or thing that the fact describes, so that the export can look for what refers to it");
    }
  }
  add("names", namesProblem(names));
  add("replaces", replacesProblem(input?.replaces, ctx.progress));
  if (!problems.length) {
    const path = await copiedFrom(statement, ctx.texts);
    if (path !== null) add("statement", `repeats three or more lines of ${displayField(path)}`);
  }
  return problems;
}

/**
 * Takes the next fact id; an id is never used twice.
 * @param {RepositoryProgress} progress The record (its nextFact moves on).
 * @returns {string} The id.
 */
export function nextFactId(progress) {
  return "F" + progress.nextFact++;
}

/**
 * The current fact that already makes a statement, ignoring white space.
 * @param {RepositoryProgress} progress The record.
 * @param {string} statement The statement.
 * @returns {string|null} Its id, or null.
 */
export function recordedAs(progress, statement) {
  return Object.values(progress.facts).find((fact) => !fact.superseded && even(fact.statement) === even(statement))?.id ?? null;
}

/**
 * Builds a fact from sound input: citations sorted and without repeats, each with the run's commit, the path's EvidenceKind and last change.
 * @param {RepositoryProgress} progress The record.
 * @param {string} id The fact's id.
 * @param {FactInput} input Sound input.
 * @param {"offered"|"accepted"} status Its status.
 * @returns {WorkingFact} The fact, with reference {names, found: null}, confirmation null, superseded null and published false.
 */
export function buildFact(progress, id, input, status) {
  const citations = new Map();
  for (const { path, lines } of input.citations) {
    const { evidenceKind, lastChanged } = progress.paths[path];
    citations.set(JSON.stringify([path, lines]), { path, commit: progress.run.commit, lines: [...lines], evidenceKind, lastChanged });
  }
  const order = (a, b) => (a.path === b.path ? a.lines[0] - b.lines[0] || a.lines[1] - b.lines[1] : a.path < b.path ? -1 : 1);
  return {
    id, topic: input.topic, statement: input.statement.trim(), citations: [...citations.values()].sort(order),
    reference: { names: [...new Set((input.names ?? []).map((name) => name.trim()))], found: null },
    confirmation: null, superseded: null, status, published: false, aboutDecision: input.aboutDecision === true,
    replaces: [...new Set(input.replaces ?? [])].sort((a, b) => a.slice(1) - b.slice(1)),
  };
}

/**
 * Searches for what refers to the things a fact describes, and records the answer (B54).
 * @param {WorkingFact} fact The fact (its reference.found is set when it has names).
 * @param {{texts: ReturnType<typeof import("./source-texts.mjs").createSourceTexts>}} ctx The texts.
 * @returns {Promise<WorkingFact>} The same fact.
 */
export async function noteReferences(fact, { texts }) {
  const { names } = fact.reference;
  const except = fact.citations.map(({ path }) => path);
  fact.reference.found = names.length ? findReferences({ names, except, texts: await texts.all() }).length > 0 : null;
  return fact;
}

/**
 * Keeps the rest of the record in step with its facts: a topic that gained one loses its gap (B51), a path that one cites loses the reason it was unused, and a disagreement with a superseded fact goes.
 * @param {RepositoryProgress} progress The record (changed in place).
 * @returns {void}
 */
export function tidyRecord(progress) {
  removeAnsweredGaps(progress);
  progress.disagreements = progress.disagreements.filter(({ facts }) => facts.every((id) => !progress.facts[id]?.superseded));
  for (const { citations, superseded } of Object.values(progress.facts)) {
    if (!superseded) for (const { path } of citations) progress.paths[path].unusedReason = null;
  }
}

/**
 * Offers facts, refusing the unsound and any whose statement is already recorded. The gap of a topic that gains a fact goes.
 * @param {RepositoryProgress} progress The record.
 * @param {FactInput[]} inputs The facts.
 * @param {object} ctx As for factProblems.
 * @returns {Promise<{offered: string[], rejected: {statement: string, problems: string[]}[]}>} New ids, and the refused. A statement suspected of holding a secret is not repeated.
 */
export async function offerFacts(progress, inputs, ctx) {
  const offered = [], rejected = [];
  for (const input of inputs) {
    const problems = await factProblems(input, ctx);
    const recorded = problems.length ? null : recordedAs(progress, input.statement);
    if (recorded) problems.push(`statement: already recorded as ${recorded}`);
    if (problems.length) {
      const statement = input?.statement;
      rejected.push({ statement: typeof statement === "string" && !scanText(statement).length ? statement : quoted(statement), problems });
      continue;
    }
    const id = nextFactId(progress);
    progress.facts[id] = await noteReferences(buildFact(progress, id, input, "offered"), ctx);
    offered.push(id);
  }
  tidyRecord(progress);
  return { offered, rejected };
}

/**
 * The best EvidenceKind among a fact's citations, under which it counts.
 * @param {FactData} fact The fact.
 * @returns {string} An EvidenceKind.
 */
export function factKind(fact) {
  return bestKind(fact.citations.map(({ evidenceKind }) => evidenceKind));
}
