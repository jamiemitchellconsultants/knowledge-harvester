// The owner team's decisions on terms that an export returned (B36, B65, ADR 0014, ADR 0015). A term waits because a
// fact it rests on was superseded, or because the source's own ontology changed under it.
import { byReturnedId } from "../lib/evidence-carrier.mjs";
import { sourceTermAddress } from "../lib/reused-terms.mjs";
import { allocateId } from "./progress.mjs";
import { citationProblems, definitionProblems, nameProblems, partialSourceFor, reusedFrom, sortedUnique, storedCitations } from "./proposals.mjs";
import { limitationsFor } from "./steering.mjs";

/** @typedef {import("../lib/evidence-carrier.mjs").ReturnedItem} ReturnedItem One term that waits for review. */
/** @typedef {import("../lib/extract-store.mjs").ExtractData} ExtractData Everything in content/_repository/ at one revision. */
/** @typedef {{gaps: Map<string, object>, lineCount: (path: string) => number, ontology: object|null, claims: {id: string, subject: string, object: string}[]}} DecisionContext The evidence, the source's ontology and the accepted claims of the Graph record. */

/** Thrown inside a decision to refuse it; caught by decideReturned. */
class Refusal extends Error {}
const refuse = (reason) => { throw new Refusal(reason); };

const filled = (value) => typeof value === "string" && value.trim() !== "";
const waitsFor = ({ causes }, change) => causes.some(({ sourceTerm }) => sourceTerm?.change === change);
const defines = (ontology, name) => ontology?.terms.some((term) => term.name === name) ?? false;
const OTHER_WAYS = "Reuse the source's term, give the group's a new name with amend, or drop it with drop-returned";

/** The page that holds a fact now, with its entry. */
function currentFact(id, gaps) {
  for (const [path, { facts }] of gaps) if (facts?.has(id) && !facts.get(id).superseded) return { path, fact: id };
  return null;
}

/** The evidence that a term stands on from now on: what the team gives, or what it had, with current facts in place of superseded ones. */
function evidenceFor({ entry, item, op, ctx: { gaps, lineCount } }) {
  if (op.supportingPages !== undefined) {
    const problems = citationProblems(op.supportingPages, gaps, lineCount);
    if (problems.length) refuse(problems.join("; "));
    return storedCitations(op.supportingPages, gaps);
  }
  if (!item) refuse(`${op.op} needs supportingPages, because no record says what ${entry.name} rests on`);
  const replacementsOf = (id) => entry.causes.find(({ fact }) => fact === id)?.replacements ?? [];
  const pages = item.supportingPages.flatMap((citation) => {
    if (!citation.fact) return [citation];
    const current = currentFact(citation.fact, gaps);
    return current ? [current] : replacementsOf(citation.fact).flatMap((id) => currentFact(id, gaps) ?? []);
  });
  if (!pages.length) refuse(`no current fact or exported page is left for ${entry.name}; give it others with supportingPages, or drop it with drop-returned`);
  return storedCitations(pages, gaps);
}

/** An accepted term with the team's new decision. */
function decided({ entry, item, op, ctx }, fields) {
  const supportingPages = evidenceFor({ entry, item, op, ctx });
  return {
    ...item, ...fields, supportingPages, partialSource: partialSourceFor(supportingPages, ctx.gaps), status: "accepted",
    decision: {
      rationale: op.rationale, ambiguityResolutions: [...(item?.decision?.ambiguityResolutions ?? [])], limitations: limitationsFor(supportingPages, ctx.gaps),
      ...(op.discussion !== undefined ? { discussion: op.discussion } : {}),
    },
  };
}

function retire(work, name) {
  work.retiredNames = sortedUnique([...(work.retiredNames ?? []), name]);
}

/** Refuses to take a name away while a published claim uses it: the kit would then fail the Vocabulary pull request. */
function checkUnused({ name }, { claims }) {
  const using = claims.filter(({ subject, object }) => subject === name || object === name).map(({ id }) => id);
  if (using.length) refuse(`${name} is used by the published claims ${using.join(", ")}. Drop those with import-graph first`);
}

/** A name that a term may take: well formed, not the source's, and not another term's. */
function checkNewName(work, id, name, ontology) {
  const [problem] = nameProblems(name);
  if (problem) refuse(problem);
  if (defines(ontology, name)) refuse(`the source defines ${name} too, so the group cannot declare it`);
  const other = [...Object.values(work.accepted), ...Object.values(work.pendingProposals)].find((each) => each.canonicalName === name && each.id !== id);
  if (other) refuse(`canonicalName ${name} is already used by ${other.id}`);
}

const DECISIONS = {
  confirm(work, { entry, item, op, ctx }) {
    const { id, name } = entry;
    if (!item) refuse(`no record says what ${name} rests on, so it cannot be confirmed. ${OTHER_WAYS}`);
    if (waitsFor(entry, "clash")) refuse(`the source defines ${name} too, so the group's own cannot stay as it is. ${OTHER_WAYS}`);
    const reuses = item.reuses ? reusedFrom(name, ctx.ontology) : null;
    if (item.reuses && !reuses) refuse(`the source no longer defines ${name}, so it cannot be reused. Give the group a term of its own with amend and a definition, or drop it with drop-returned`);
    work.accepted[id] = decided({ entry, item, op, ctx }, reuses ? { reuses } : {});
    return id;
  },

  amend(work, { entry, item, op, ctx }) {
    const { id, name } = entry, { canonicalName = name, definition } = op;
    if (!item) refuse(`no record says what ${name} means, so it cannot be amended. ${OTHER_WAYS}`);
    if (op.canonicalName === undefined && definition === undefined) refuse("amend needs a new canonicalName or definition; use confirm when the words stay");
    if (definition !== undefined && definitionProblems(definition).length) refuse("definition is empty");
    if (item.reuses && definition === undefined) refuse(`${name} has the source's definition. To make it a term of the group's own, give it a definition`);
    const renamed = canonicalName !== name;
    if (renamed) checkNewName(work, id, canonicalName, ctx.ontology);
    else if (waitsFor(entry, "clash") || (item.reuses && defines(ctx.ontology, name))) refuse(`the source defines ${name} too, so the group's own term needs another name`);
    // A claim on a reused term has a node that denotes the source's term, so it cannot stay when the term becomes the group's own.
    if (renamed || item.reuses) checkUnused(entry, ctx);
    const { reuses, ...own } = item;
    const synonyms = renamed && !defines(ctx.ontology, name) ? sortedUnique([...item.synonyms, name]) : item.synonyms;
    work.accepted[id] = decided({ entry, item: own, op, ctx }, { canonicalName, definition: definition ?? item.definition, synonyms: synonyms.filter((each) => each !== canonicalName) });
    if (renamed) retire(work, name);
    return id;
  },

  reuse(work, { entry, item, op, ctx }) {
    const { name } = entry;
    if (item?.reuses) refuse(`${name} reuses the source's term already; use confirm`);
    const reuses = reusedFrom(name, ctx.ontology);
    if (!reuses) refuse(`the source does not define ${name}, so it cannot be reused`);
    if (!sourceTermAddress({ name, namespace: reuses.namespace })) refuse(`the source gives ${name} an address that cannot be written as Turtle, so it cannot be reused`);
    checkUnused(entry, ctx);
    const fields = { canonicalName: name, definition: "", reuses };
    const term = decided({ entry, item, op, ctx }, item ? fields : { ...fields, synonyms: [], unresolved: [], ambiguityResolutions: [] });
    const id = item ? entry.id : allocateId(work, "t");
    work.accepted[id] = { ...term, id };
    retire(work, name);
    return id;
  },

  "drop-returned"(work, { entry, item, op, ctx }) {
    const { id, name } = entry;
    checkUnused(entry, ctx);
    work.dropped[id] = { ...(item ?? { id, canonicalName: name }), reason: op.reason };
    delete work.accepted[id];
    retire(work, name);
    return id;
  },
};

/** The operations that decide a returned term. */
export const RETURNED_OPERATIONS = Object.keys(DECISIONS);

/**
 * Applies the team's decision on a returned term (B36). A refusal changes nothing.
 * - {op: "confirm", id, rationale, supportingPages?}: the term stands on current evidence. Without supportingPages, superseded facts give way to their current replacements and everything else stays. It is refused when no current fact or exported page is left. reviewedAt becomes each fact's current commit, and a reused term takes the source's current definition.
 * - {op: "amend", id, rationale, canonicalName?, definition?, supportingPages?}: as confirm, with new words. With a definition, a reused term becomes one of the group's own.
 * - {op: "reuse", id, rationale, supportingPages?}: a declared term that clashes becomes a reference to the source's.
 * - {op: "drop-returned", id, reason}: the term goes from the vocabulary.
 * confirm is refused for a term that clashes or that the source dropped. A new name may not be one the source defines. Dropping, renaming or reusing a term that a published claim uses, or making a reused one the group's own, is refused, naming the claims and import-graph.
 * A "term:<Name>" entry has no accepted term: it can only be dropped, or reused with supportingPages, which gives it an id.
 * A name that is no longer used is added to progress.retiredNames, so that the writer removes its row.
 * @param {object} progress The Vocabulary record (changed in place unless refused).
 * @param {object} op The operation. The first three also take a discussion, as accept does.
 * @param {DecisionContext} ctx The evidence, the source's ontology and the claims.
 * @returns {{changed: string[]} | {refused: string}} The decided id.
 */
export function decideReturned(progress, op, ctx) {
  const waiting = progress.returnedForReview ?? {};
  if (typeof op?.id !== "string" || !Object.hasOwn(waiting, op.id)) return { refused: `${op?.id} is not waiting for review` };
  if (op.op === "drop-returned" ? !filled(op.reason) : !filled(op.rationale)) return { refused: op.op === "drop-returned" ? "drop-returned needs a reason" : `${op.op} needs a rationale` };
  if (op.discussion !== undefined && !filled(op.discussion)) return { refused: `${op.op}'s discussion, when given, must be a link to the pull request comment` };
  const work = structuredClone(progress);
  let id;
  try {
    id = DECISIONS[op.op](work, { entry: work.returnedForReview[op.id], item: work.accepted[op.id], op, ctx });
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
  delete work.returnedForReview[op.id];
  Object.assign(progress, work);
  return { changed: [id] };
}

/**
 * Why new work waits while a record holds returned items, or null (B36).
 * @param {object} progress The record.
 * @param {string} noun "term" or "claim".
 * @returns {string|null} The message, which says how to see the items and how the team can put them off.
 */
export function returnedFirst(progress, noun) {
  const waiting = Object.keys(progress.returnedForReview ?? {}).length;
  if (!waiting) return null;
  return `${waiting} ${waiting === 1 ? `${noun} was` : `${noun}s were`} returned for review and ${waiting === 1 ? "comes" : "come"} before new work. See them with the returned command and decide each with steer, or add --skip-returned when the team wants to put them off`;
}

/**
 * A returned item's causes for the team, each with the old fact and the facts that replace it.
 * @param {import("../lib/evidence-carrier.mjs").ReturnedCause[]} causes The causes.
 * @param {ExtractData|null} extract The extract.
 * @returns {object[]} The causes in words; replacements holds ids, and fact and replacementFacts what those facts say and cite.
 */
export function describeCauses(causes, extract) {
  const shown = (id) => {
    const fact = extract?.facts.get(id);
    return fact ? { id, path: extract.pageOf.get(id), lines: extract.lineRanges.get(id), statement: fact.statement, citations: fact.citations.map(({ path, commit, lines }) => ({ path, commit, lines })) } : { id };
  };
  return causes.map(({ cause, reason, fact, replacements, sourceTerm }) => ({
    cause, reason, replacements, ...(fact ? { fact: shown(fact), replacementFacts: replacements.map(shown) } : {}), ...(sourceTerm ? { sourceTerm: { ...sourceTerm, path: extract?.manifest.ontology?.path ?? null } } : {}),
  }));
}

/**
 * A returned term for the team: its name, definition and decision; each cause in words with the old fact and its replacements; and for a source term its current and earlier descriptions.
 * @param {{progress: object, extract: ExtractData}} input The record and the extract.
 * @returns {object[]} One entry for each returned item, by id.
 */
export function describeReturned({ progress, extract }) {
  return Object.values(progress.returnedForReview ?? {}).sort(byReturnedId).map(({ id, name, causes }) => {
    const item = progress.accepted[id];
    return {
      id, name, definition: item?.definition ?? null, ...(item?.reuses ? { reuses: sourceTermAddress({ name, namespace: item.reuses.namespace }) } : {}), rationale: item?.decision?.rationale ?? null,
      causes: describeCauses(causes, extract),
    };
  });
}
