// The owner team's decisions on claims that an export returned (B36, ADR 0014). A claim waits because a fact it rests on
// was superseded. The published claim stands until the team decides.
import { partialSourceFor } from "../extract/proposals.mjs";
import { describeCauses } from "../extract/returned.mjs";
import { byReturnedId } from "../lib/evidence-carrier.mjs";
import { claimStatement, resolveLineCitations, validateClaim } from "./claims.mjs";
import { decisionFrom } from "./steering.mjs";

/** @typedef {import("./claims.mjs").GraphClaimData} GraphClaimData A claim. */
/** @typedef {import("../lib/extract-store.mjs").ExtractData} ExtractData Everything in content/_repository/ at one revision. */

/** Thrown inside a decision to refuse it; caught by applied. */
class Refusal extends Error {}
const refuse = (reason) => { throw new Refusal(reason); };

const filled = (value) => typeof value === "string" && value.trim() !== "";

/** Runs a decision on a copy of the record, so that a refusal changes nothing. */
function applied(progress, change) {
  const work = structuredClone(progress);
  try {
    const id = change(work);
    Object.assign(progress, work);
    return { changed: [id] };
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
}

/** Whether a fact is on a page now and still current. */
const isCurrent = (id, gaps) => [...gaps.values()].some(({ facts }) => facts?.has(id) && !facts.get(id).superseded);

/** The citations a claim stands on from now on: what the team gives, or what it had, with current facts in place of superseded ones. */
function citationsFor({ claim, causes, op, gaps }) {
  if (op.citations !== undefined) return op.citations;
  const replacementsOf = (id) => causes.find(({ fact }) => fact === id)?.replacements ?? [];
  const pageOf = (id) => [...gaps].find(([, { facts }]) => facts?.has(id))?.[0];
  const citations = claim.citations.flatMap((citation) => {
    if (!citation.fact) return [citation];
    const ids = isCurrent(citation.fact, gaps) ? [citation.fact] : replacementsOf(citation.fact).filter((id) => isCurrent(id, gaps));
    return ids.map((fact) => ({ path: pageOf(fact), fact }));
  });
  if (!citations.length) refuse(`no current fact or exported page is left for ${claimStatement(claim)}; give it others with citations, or drop it with drop-returned`);
  return citations;
}

/** The claim with the team's new decision, checked as a new claim is. */
function decided(work, { id, op, ctx }, fields = {}) {
  const claim = { ...work.accepted[id], ...fields };
  const citations = citationsFor({ claim, causes: work.returnedForReview[id].causes, op, gaps: ctx.gaps });
  const { problems, needsProposal } = validateClaim({ ...claim, citations }, ctx);
  if (needsProposal) problems.push(`relationship ${claim.relationship} is not on the RelationshipMasterList. Offer the claim as a new one, which is held until the division adds the relationship, and drop this one with drop-returned`);
  if (problems.length) refuse(problems.join("; "));
  claim.citations = resolveLineCitations(citations, ctx.gaps).citations;
  const result = decisionFrom(claim, op);
  if (result.problems) refuse(result.problems.join("; "));
  work.accepted[id] = { ...claim, partialSource: partialSourceFor(claim.citations, ctx.gaps), decision: result.decision };
}

function drop(work, id, reason) {
  work.dropped[id] = { ...work.accepted[id], reason };
  delete work.accepted[id];
}

const DECISIONS = {
  confirm(work, input) {
    const { subject, relationship, object } = input.op;
    if ([subject, relationship, object].some((value) => value !== undefined)) refuse("confirm keeps the claim as it is; use amend to change its subject, relationship or object");
    decided(work, input);
  },
  amend(work, input) {
    const { id, op } = input, before = work.accepted[id];
    const changed = Object.fromEntries(["subject", "relationship", "object"].filter((field) => op[field] !== undefined).map((field) => [field, op[field]]));
    const statement = claimStatement({ ...before, ...changed });
    if (statement === claimStatement(before)) refuse("amend needs another subject, relationship or object; use confirm when the claim stays");
    const other = [...Object.values(work.accepted), ...Object.values(work.pendingProposals)].find((each) => each.id !== id && claimStatement(each) === statement);
    if (other) refuse(`${statement} is already ${other.status} as ${other.id}`);
    decided(work, input, changed);
  },
  "drop-returned"(work, { id, op }) {
    if (!filled(op.reason)) refuse("drop-returned needs a reason");
    drop(work, id, op.reason);
  },
};

/** The operations that decide a returned claim. */
export const RETURNED_OPERATIONS = Object.keys(DECISIONS);

/**
 * Applies the team's decision on a returned claim (B36). A refusal changes nothing.
 * - {op: "confirm", id, rationale, confidence, confidenceReason, citations?, evidenceBasis}: as accept, on current evidence. Without citations, superseded facts give way to their current replacements. Refused when nothing current is left.
 * - {op: "amend", id, ..., subject?, relationship?, object?}: the same, with a changed claim, checked as a new one is.
 * - {op: "drop-returned", id, reason}.
 * @param {object} progress The Graph record (changed in place unless refused).
 * @param {object} op The operation.
 * @param {Parameters<typeof validateClaim>[1]} ctx As for validateClaim.
 * @returns {{changed: string[]} | {refused: string}} The decided claim.
 */
export function decideReturnedClaim(progress, op, ctx) {
  const waiting = progress.returnedForReview ?? {}, id = op?.id;
  if (typeof id !== "string" || !Object.hasOwn(waiting, id)) return { refused: `${id} is not waiting for review` };
  return applied(progress, (work) => {
    DECISIONS[op.op](work, { id, op, ctx });
    delete work.returnedForReview[id];
    return id;
  });
}

/**
 * Takes back an accepted claim that does not wait for review: {op: "drop", id, reason}. The team needs this when the source's own ontology makes a term of the claim change, because the vocabulary cannot give up a term that a claim uses (B65).
 * @param {object} progress The Graph record (changed in place unless refused).
 * @param {{id: string, reason: string}} op The operation.
 * @returns {{changed: string[]} | {refused: string}} The claim, which leaves the published graph with the next Graph pull request.
 */
export function dropAcceptedClaim(progress, op) {
  return applied(progress, (work) => {
    if (!filled(op.reason)) refuse("drop needs a reason");
    drop(work, op.id, op.reason);
    if (work.returnedForReview) delete work.returnedForReview[op.id];
    return op.id;
  });
}

/**
 * The returned claims for the team: each with its evidence and its decision, and each cause with the old fact and its replacements.
 * @param {{progress: object, extract: ExtractData|null}} input The Graph record and the extract.
 * @returns {object[]} One entry for each returned claim, by id.
 */
export function describeReturnedClaims({ progress, extract }) {
  return Object.values(progress.returnedForReview ?? {}).sort(byReturnedId).map(({ id, name, causes }) => {
    const { citations = [], decision = null } = progress.accepted[id] ?? {};
    return { id, name, citations, decision, causes: describeCauses(causes, extract) };
  });
}
