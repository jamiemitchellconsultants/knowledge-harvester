// GraphClaim validation and offering (C12, B27, B18, B28, B56). Every rule a claim must meet is checked here,
// not left to the extraction agent: two vocabulary terms, a relationship, and cited exported lines that stay
// inside the page and never rest on an unconverted placeholder.
import { allocateId } from "../extract/progress.mjs";
import { citationProblems, partialSourceFor } from "../extract/proposals.mjs";
import { recordedName } from "../lib/extraction-records.mjs";
import { resolveFactCitations } from "../lib/fact-evidence.mjs";
import { REUSED_PREFIX, referencedNames } from "../lib/reused-terms.mjs";

/**
 * @typedef {{path: string, startLine: number, endLine: number, fact?: string, reviewedAt?: string}} LineCitation Cited lines of a page. For an ExtractPage they are one fact's whole block, with the fact's id and the source commit it was read at (B23).
 * @typedef {object} GraphClaimData
 * @property {string} id "c-<n>".
 * @property {string} subject Vocabulary term name.
 * @property {string} relationship Master-list relationship name.
 * @property {string} object Vocabulary term name.
 * @property {LineCitation[]} citations Cited exported lines and facts.
 * @property {{text: string, citations: LineCitation[]}[]} conditions Conditions the evidence supports (B56).
 * @property {{pages: object[]}|null} partialSource As for terms (B18).
 * @property {"offered"|"held"|"accepted"} status Review status.
 * @property {string[]} unresolved Open conflicts affecting it.
 * @property {string|null} heldFor RelationshipProposal id while held (B28).
 * @property {object|null} decision Filled on acceptance.
 */

/** Turtle's local name for a class declaration: ":Name a owl:Class". */
const CLASS_DECLARATION = /^:([A-Za-z_][\w-]*)\s+a\s+owl:Class\b/gm;

/**
 * The terms the group declares in its Turtle (":Name a owl:Class").
 * @param {string} ttlText Turtle.
 * @returns {Set<string>} Names.
 */
export function vocabularyTerms(ttlText) {
  return new Set([...String(ttlText ?? "").matchAll(CLASS_DECLARATION)].map((match) => match[1]));
}

/**
 * The terms a claim may join (B45): those the group declares and those it reuses from the source's own ontology.
 * @param {string} ttlText The vocabulary.
 * @returns {Map<string, string>} Name to the local name a node denotes: "Depot" to "Depot", and a reused "Order" to "reused-Order".
 */
export function joinableTerms(ttlText) {
  return new Map([...[...vocabularyTerms(ttlText)].map((name) => [name, name]), ...referencedNames(String(ttlText ?? "")).map((name) => [name, REUSED_PREFIX + name])]);
}

/** "<subject> <relationship> <object>", how a claim is named to the owner team. */
export const claimStatement = recordedName;

/** Line citations in the shape the proposal checks use. Only a fact may be cited without lines. */
const asCitations = (citations, gaps) => citations.map(({ path, startLine, endLine, fact } = {}) => ({
  path,
  ...(gaps.get(path)?.facts && startLine === undefined && endLine === undefined ? {} : { lines: [startLine, endLine] }),
  ...(fact === undefined ? {} : { fact }),
}));

/**
 * Turns a claim's citations of ExtractPages into whole facts (B23). On input such a citation is {path, fact} or {path, startLine, endLine}; a fact's id decides when both are given. A citation of any other page keeps its lines.
 * @param {{path: string, startLine?: number, endLine?: number, fact?: string}[]} citations The citations.
 * @param {Map<string, object>} gaps Page path to entry, as loadEvidence gives it.
 * @returns {{citations: LineCitation[], problems: string[]}} The citations, naming a fact once, and a problem for each that states no fact or a superseded one.
 */
export function resolveLineCitations(citations, gaps) {
  const { citations: resolved, problems } = resolveFactCitations(asCitations(citations, gaps), gaps);
  return {
    citations: resolved.map(({ path, lines: [startLine, endLine], fact, reviewedAt }) => ({ path, startLine, endLine, ...(gaps.get(path)?.facts ? { fact, reviewedAt } : {}) })),
    problems,
  };
}

/** A claim's conditions, with their citations resolved. */
export const resolveConditions = (conditions, gaps) => conditions.map(({ text, citations }) => ({ text, citations: resolveLineCitations(citations, gaps).citations }));

/** Problems with a list of line citations, prefixed with the field they belong to. */
function lineCitationProblems(citations, field, ctx) {
  if (!Array.isArray(citations) || citations.length === 0) return [`${field}: at least one cited line range is required.`];
  return citationProblems(asCitations(citations, ctx.gaps), ctx.gaps, ctx.lineCount).map((problem) => problem.replace(/^supportingPages/, field));
}

/**
 * Validates claim input (B27, B18, B56):
 * - subject and object are vocabulary terms, declared or reused (B45);
 * - there is at least one citation;
 * - each citation is an exported page, within its line count, and touches no placeholder line, or a current fact (B23);
 * - each condition has text and at least one valid citation.
 * An unlisted relationship is not a problem: it sets needsProposal (B28). A retired one is a problem that names its
 * replacement, and never a proposal, because the division never reuses a name (B28).
 * @param {{subject: string, relationship: string, object: string, citations: LineCitation[], conditions?: {text: string, citations: LineCitation[]}[]}} input Claim fields.
 * @param {{terms: Set<string>, relationships: Map<string, object>, retired?: Map<string, import("../lib/master-list.mjs").Relationship>, gaps: Map<string, import("../extract/batches.mjs").PageGaps>, lineCount: (path: string) => number}} ctx Vocabulary, the master list's current and retired entries (retired defaults to empty), gaps and a line counter.
 * @returns {{problems: string[], needsProposal: boolean}} The result.
 */
export function validateClaim(input, ctx) {
  const problems = [];
  for (const field of ["subject", "object"]) {
    if (!ctx.terms.has(input?.[field])) problems.push(`${field} ${input?.[field]} is not a vocabulary term.`);
  }
  if (typeof input?.relationship !== "string" || !input.relationship) problems.push("relationship is empty.");
  problems.push(...lineCitationProblems(input?.citations, "citations", ctx));
  (input?.conditions ?? []).forEach((condition, index) => {
    if (typeof condition?.text !== "string" || !condition.text.trim()) problems.push(`conditions[${index}]: text is empty.`);
    problems.push(...lineCitationProblems(condition?.citations, `conditions[${index}]`, ctx));
  });
  const named = typeof input?.relationship === "string" && input.relationship !== "";
  const retired = named ? (ctx.retired ?? new Map()).get(input.relationship) : undefined;
  if (retired) {
    problems.push(retired.replacedBy
      ? `relationship ${retired.name} is retired on the RelationshipMasterList; use ${retired.replacedBy} instead.`
      : `relationship ${retired.name} is retired on the RelationshipMasterList with no replacement; use a current relationship, or draft a relationship proposal under a new name.`);
  }
  const needsProposal = named && !retired && !ctx.relationships.has(input.relationship);
  return { problems, needsProposal };
}

/**
 * A decision's evidence basis where its facts are now. An export moves a claim's citations when a page's lines shift, and leaves the decision as it was made (B34).
 * @param {GraphClaimData} claim A claim with its decision.
 * @returns {object[]} The entries, each fact at the lines of the claim's own citation.
 */
export function currentBasis({ citations, decision }) {
  return (decision?.evidenceBasis ?? []).map((entry) => {
    const { path, startLine, endLine } = (entry.fact && citations.find(({ fact }) => fact === entry.fact)) || entry;
    return { ...entry, path, startLine, endLine };
  });
}

/**
 * Offers valid claims: listed relationships become "offered"; unlisted ones become "held" until a proposal merges.
 * A claim with the same subject, relationship and object as one already offered, held or accepted is refused.
 * @param {import("../extract/progress.mjs").ExtractionProgressData} progress Graph progress (changed in place).
 * @param {object[]} inputs Claim inputs.
 * @param {Parameters<typeof validateClaim>[1]} ctx As for validateClaim.
 * @returns {{offered: string[], held: string[], rejected: {claim: string, problems: string[]}[]}} The result.
 */
export function offerClaims(progress, inputs, ctx) {
  const result = { offered: [], held: [], rejected: [] };
  for (const input of Array.isArray(inputs) ? inputs : []) {
    const { problems, needsProposal } = validateClaim(input, ctx);
    const statement = claimStatement(input ?? {});
    const existing = [...Object.values(progress.pendingProposals), ...Object.values(progress.accepted)].find((c) => claimStatement(c) === statement);
    if (!problems.length && existing) problems.push(`${statement} is already offered as ${existing.id}.`);
    if (problems.length) {
      result.rejected.push({ claim: statement, problems });
      continue;
    }
    const id = allocateId(progress, "c");
    const { citations } = resolveLineCitations(input.citations, ctx.gaps);
    progress.pendingProposals[id] = {
      id, subject: input.subject, relationship: input.relationship, object: input.object, citations,
      conditions: resolveConditions(input.conditions ?? [], ctx.gaps),
      partialSource: partialSourceFor(citations, ctx.gaps),
      status: needsProposal ? "held" : "offered", unresolved: [], heldFor: null, decision: null,
    };
    (needsProposal ? result.held : result.offered).push(id);
  }
  return result;
}
