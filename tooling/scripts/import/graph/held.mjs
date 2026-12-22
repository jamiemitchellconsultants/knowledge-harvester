// Relationship proposals and held claims (C12, B28, B62): a claim whose relationship is not on the primary
// division's master list is held until the owner team's proposal to that division merges.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { allocateId } from "../extract/progress.mjs";
import { claimStatement, currentBasis } from "./claims.mjs";

/** Why a claim whose conditions change its meaning is held (ADR 0008, B56): the kit's source graph cannot carry conditions. */
export const CONDITIONS_HELD_REASON = "conditions cannot be represented in the source graph";

/** Where drafted relationship proposals are written. */
export const PROPOSALS_DIR = "import/relationship-proposals";

/**
 * Drafts a RelationshipProposal for a relationship missing from the master list, writes it to import/relationship-proposals/<name>.md for the owner team to submit by fork and pull request, and holds the given claims on it (B28).
 * @param {{cwd: string, progress: import("../extract/progress.mjs").ExtractionProgressData, relationship: string, definition: string, claims: string[], primaryDivision: string}} input Context.
 * @returns {{id: string, path: string}} The "r-<n>" id and the file written.
 * @throws {Error} When the relationship or definition is empty, or a claim is not an offered or held claim.
 */
export function draftRelationshipProposal({ cwd, progress, relationship, definition, claims, primaryDivision }) {
  if (!/^[A-Za-z][\w-]*$/.test(relationship ?? "")) throw new Error("relationship must be a name of letters, digits, hyphens or underscores");
  if (typeof definition !== "string" || !definition.trim()) throw new Error("definition is empty");
  const held = (claims ?? []).map((id) => progress.pendingProposals[id] ?? (() => { throw new Error(`${id} is not an offered or held claim`); })());
  const id = allocateId(progress, "r");
  const path = `${PROPOSALS_DIR}/${relationship}.md`;
  const text = [
    `# Relationship proposal: ${relationship}`,
    "",
    `Relationship: ${relationship}`,
    "",
    `Definition: ${definition}`,
    "",
    "Claims waiting on it:",
    "",
    ...held.map((claim) => `- ${claimStatement(claim)}`),
    "",
    `Submit to ${primaryDivision} by fork and pull request.`,
    "",
  ].join("\n");
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), text);
  progress.relationshipProposals ??= {};
  progress.relationshipProposals[id] = { id, relationship, definition, claims: held.map((c) => c.id), status: "drafted", reference: null, path };
  for (const claim of held) {
    claim.status = "held";
    claim.heldFor = id;
  }
  return { id, path };
}

/**
 * Records a proposal's status as the owner team reports it. A merged proposal returns its claims to "offered" with heldFor cleared; they are validated again when offered next.
 * @param {import("../extract/progress.mjs").ExtractionProgressData} progress Graph progress.
 * @param {string} id Proposal id.
 * @param {{status: "submitted"|"merged"|"rejected"|"deferred", reference?: string}} update The status and the division pull request URL.
 * @returns {{changed: string[]}} The proposal and its claims.
 * @throws {Error} For an unknown proposal or status.
 */
export function updateProposal(progress, id, update) {
  const proposal = progress.relationshipProposals?.[id];
  if (!proposal) throw new Error(`${id} is not a relationship proposal`);
  if (!["submitted", "merged", "rejected", "deferred"].includes(update?.status)) throw new Error("status must be submitted, merged, rejected or deferred");
  proposal.status = update.status;
  if (update.reference) proposal.reference = update.reference;
  if (update.status === "merged") {
    for (const claimId of proposal.claims) {
      const claim = progress.pendingProposals[claimId];
      if (claim?.heldFor === id) {
        claim.status = "offered";
        claim.heldFor = null;
      }
    }
  }
  return { changed: [id, ...proposal.claims] };
}

/**
 * The held claims as the graph decisions record them (B56, B62). Each one carries:
 * - its evidence: the citations, and the conditions with their citations;
 * - why it is held;
 * - the owner team's decision, when it was accepted and then held for its conditions;
 * - any proposal, with its reference and status.
 * @param {import("../extract/progress.mjs").ExtractionProgressData} progress Graph progress.
 * @returns {{claim: string, subject: string, relationship: string, object: string, citations: object[], conditions: {text: string, citations: object[]}[], reason: string, decision: object|null, proposal: {id: string, reference: string|null, status: string}|null}[]} Sorted by claim id.
 */
export function heldClaims(progress) {
  const byNumber = (a, b) => Number(a.id.split("-")[1]) - Number(b.id.split("-")[1]);
  return Object.values(progress.pendingProposals).filter((claim) => claim.status === "held").sort(byNumber).map((claim) => {
    const proposal = claim.heldFor ? progress.relationshipProposals?.[claim.heldFor] : null;
    return {
      claim: claim.id, subject: claim.subject, relationship: claim.relationship, object: claim.object, citations: structuredClone(claim.citations),
      conditions: structuredClone(claim.conditions ?? []),
      reason: proposal ? `waiting for relationship proposal ${proposal.id} (${proposal.relationship})` : claim.heldReason ?? "waiting for a relationship proposal",
      decision: claim.decision ? structuredClone({ ...claim.decision, evidenceBasis: currentBasis(claim) }) : null,
      proposal: proposal ? { id: proposal.id, reference: proposal.reference, status: proposal.status } : null,
    };
  });
}
