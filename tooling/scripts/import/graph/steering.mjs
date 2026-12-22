// Steering graph claims (C12, B54, B56): the owner team accepts, drops or corrects claims. Each operation runs
// on a copy of the record, so a refusal leaves it unchanged.
import { partialSourceFor } from "../extract/proposals.mjs";
import { resolveConditions, resolveLineCitations, validateClaim } from "./claims.mjs";
import { CONDITIONS_HELD_REASON } from "./held.mjs";

/** The confidence words a decision may use (B54). */
export const CONFIDENCE = ["high", "medium", "low"];
/** The basis of each piece of evidence (B54). */
export const EVIDENCE_BASIS = ["firsthand", "documentation", "inference"];

const filled = (value) => typeof value === "string" && value.trim() !== "";
const rangeOf = (c) => `${c.fact ? `${c.fact}, ` : ""}${c.path}${c.startLine === undefined ? "" : ` lines ${c.startLine}–${c.endLine}`}`;
/** Whether an evidence basis is for a citation: a fact's id decides when the entry has one. */
const isFor = (entry, citation) => entry?.path === citation.path && (entry.fact !== undefined
  ? entry.fact === citation.fact
  : entry.startLine === citation.startLine && entry.endLine === citation.endLine);

/** Thrown inside an operation to refuse it; caught by applyClaimSteering. */
class Refusal extends Error {}
const refuse = (reason) => { throw new Refusal(reason); };

/** The offered or held claim with this id, or a refusal. */
const pendingClaim = (work, id) => work.pendingProposals[id] ?? refuse(`${id} is not an offered claim`);

/** Refuses a claim whose evidence no longer stands, and gives each fact it cites its present lines (B23). */
function refreshEvidence(claim, gaps) {
  const { citations, problems } = resolveLineCitations(claim.citations, gaps);
  const onConditions = (claim.conditions ?? []).flatMap((condition) => resolveLineCitations(condition.citations, gaps).problems);
  if (problems.length) refuse(`${claim.id} rests on evidence that does not stand: ${problems.join("; ")}. Give it current evidence with set-citations, or drop it`);
  if (onConditions.length) refuse(`a condition of ${claim.id} rests on evidence that does not stand: ${onConditions.join("; ")}. Give it current evidence with set-conditions, or drop the claim`);
  claim.citations = citations;
  claim.conditions = resolveConditions(claim.conditions ?? [], gaps);
}

/** Problems with an evidence basis: one entry per citation, each with a known basis. */
function evidenceBasisProblems(claim, evidenceBasis) {
  if (!Array.isArray(evidenceBasis)) return ["evidenceBasis must be an array"];
  const problems = [];
  for (const citation of claim.citations) {
    const [entry, another] = evidenceBasis.filter((e) => isFor(e, citation));
    if (another && citation.fact) problems.push(`evidenceBasis names ${citation.fact} more than once`);
    else if (!entry) problems.push(`evidenceBasis needs one entry for each citation: ${rangeOf(citation)} has none`);
    else if (!EVIDENCE_BASIS.includes(entry.basis)) problems.push(`evidenceBasis for ${rangeOf(citation)}: basis must be firsthand, documentation or inference`);
  }
  for (const entry of evidenceBasis) {
    if (!claim.citations.some((c) => isFor(entry, c))) problems.push(`evidenceBasis: ${rangeOf(entry)} is not one of the claim's citations`);
  }
  return problems;
}

/**
 * The owner team's decision on a claim, from an accepting operation (B54).
 * @param {import("./claims.mjs").GraphClaimData} claim The claim, with the citations it is decided on.
 * @param {object} op The operation's rationale, confidence, confidenceReason, evidenceBasis and expertInput.
 * @returns {{problems: string[]} | {decision: object}} What is missing or wrong, or the decision.
 */
export function decisionFrom(claim, op) {
  const problems = [
    ...(filled(op.rationale) ? [] : ["rationale is empty"]),
    ...(CONFIDENCE.includes(op.confidence) ? [] : ["confidence must be high, medium or low"]),
    ...(filled(op.confidenceReason) ? [] : ["confidenceReason is empty"]),
    ...evidenceBasisProblems(claim, op.evidenceBasis),
  ];
  if (problems.length) return { problems };
  return {
    decision: {
      rationale: op.rationale, confidence: op.confidence, confidenceReason: op.confidenceReason,
      evidenceBasis: op.evidenceBasis.map((entry) => ({ ...claim.citations.find((citation) => isFor(entry, citation)), basis: entry.basis })),
      ...(filled(op.expertInput) ? { expertInput: op.expertInput } : {}),
    },
  };
}

const OPERATIONS = {
  accept(work, op, ctx) {
    const claim = pendingClaim(work, op.id);
    if (claim.status === "held") refuse(`${op.id} is held (${claim.heldFor ? `waiting for ${claim.heldFor}` : claim.heldReason ?? "held"}); it cannot be accepted`);
    if (claim.unresolved?.length) refuse(`${op.id} has unresolved conflicts: ${claim.unresolved.join(", ")}`);
    refreshEvidence(claim, ctx.gaps);
    const { problems, decision } = decisionFrom(claim, op);
    if (problems) refuse(problems.join("; "));
    // ADR 0008: the source graph cannot carry conditions, so a conditional claim is held rather than published without them.
    if (claim.conditions?.length) {
      claim.status = "held";
      claim.heldReason = CONDITIONS_HELD_REASON;
      claim.decision = decision;
      return [op.id];
    }
    delete work.pendingProposals[op.id];
    work.accepted[op.id] = { ...claim, status: "accepted", decision };
    return [op.id];
  },
  drop(work, op) {
    const claim = pendingClaim(work, op.id);
    if (!filled(op.reason)) refuse("drop needs a reason");
    delete work.pendingProposals[op.id];
    work.dropped[op.id] = { ...claim, reason: op.reason };
    return [op.id];
  },
  "set-citations"(work, op, ctx) {
    const claim = pendingClaim(work, op.id);
    const { problems } = validateClaim({ ...claim, citations: op.citations, conditions: [] }, ctx);
    if (problems.length) refuse(problems.join("; "));
    claim.citations = resolveLineCitations(op.citations, ctx.gaps).citations;
    claim.partialSource = partialSourceFor(claim.citations, ctx.gaps);
    return [op.id];
  },
  "set-conditions"(work, op, ctx) {
    const claim = pendingClaim(work, op.id);
    if (!Array.isArray(op.conditions)) refuse("conditions must be an array");
    if (claim.heldReason === CONDITIONS_HELD_REASON && op.conditions.length === 0) {
      refuse(`${op.id} is held because its conditions cannot be represented in the source graph; removing them would publish it unconditionally.`);
    }
    const { problems } = validateClaim({ ...claim, conditions: op.conditions }, ctx);
    if (problems.length) refuse(problems.join("; "));
    claim.conditions = resolveConditions(op.conditions, ctx.gaps);
    return [op.id];
  },
};

/**
 * Applies one steering operation to graph claims (B54, B56):
 * - {"op":"accept","id","rationale","confidence":"high"|"medium"|"low","confidenceReason","evidenceBasis":[{path,startLine,endLine,basis}],"expertInput"?}: one basis entry per citation, which may name a fact as {path,fact,basis}, refused while the claim is held or unresolved, or rests on a fact that is no longer current (B23); a claim with conditions is held with CONDITIONS_HELD_REASON and the decision, not accepted (ADR 0008);
 * - {"op":"drop","id","reason"};
 * - {"op":"set-citations","id","citations"}: revalidated against the vocabulary, gaps and line counts;
 * - {"op":"set-conditions","id","conditions"}: replaces the conditions; refused when it would empty the conditions of a claim held for them.
 * @param {import("../extract/progress.mjs").ExtractionProgressData} progress Graph progress; replaced in place only on success.
 * @param {{op: string}} op The operation.
 * @param {Parameters<typeof validateClaim>[1]} ctx As for validateClaim.
 * @returns {{changed: string[]} | {refused: string}} The claims changed, or why it was refused.
 */
export function applyClaimSteering(progress, op, ctx) {
  const operation = OPERATIONS[op?.op];
  if (!operation) return { refused: `unknown operation ${JSON.stringify(op?.op)}; expected one of ${Object.keys(OPERATIONS).join(", ")}` };
  const work = structuredClone(progress);
  try {
    const changed = operation(work, op, ctx);
    Object.assign(progress, work);
    return { changed };
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
}
