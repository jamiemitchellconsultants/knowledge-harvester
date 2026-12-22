// Conflicting claims (C12, B56): claims that disagree, or hold only in distinct contexts, are recorded as a
// conflict, each with conditions and their evidence, and stay unresolved until the owner team decides or defers.
import { allocateId } from "../extract/progress.mjs";

/**
 * Records claims that conflict or apply only in distinct contexts (B56). Each claim must have conditions with citations. The affected claims are marked unresolved.
 * Conflicts are stored with the ambiguities, as {id, kind: "conflict", status, summary, affects}.
 * @param {import("../extract/progress.mjs").ExtractionProgressData} progress Graph progress.
 * @param {{claims: string[], summary: string}} input Two or more claim ids and a one-line summary.
 * @returns {{id: string} | {refused: string}} The "a-<n>" id, or why it was refused.
 */
export function addConflict(progress, input) {
  const claims = Array.isArray(input?.claims) ? [...new Set(input.claims)] : [];
  if (claims.length < 2) return { refused: "a conflict needs at least two claims" };
  if (typeof input.summary !== "string" || !input.summary.trim()) return { refused: "a conflict needs a one-line summary" };
  for (const id of claims) {
    const claim = progress.pendingProposals[id];
    if (!claim) return { refused: `${id} is not an offered claim` };
    const conditions = claim.conditions ?? [];
    if (conditions.length === 0 || !conditions.every((c) => (c.citations ?? []).length > 0)) {
      return { refused: `${id} has no conditions with cited evidence; record the context each claim holds in before recording the conflict` };
    }
  }
  const id = allocateId(progress, "a");
  progress.ambiguities[id] = { id, kind: "conflict", status: "open", summary: input.summary, affects: claims };
  for (const claimId of claims) {
    const claim = progress.pendingProposals[claimId];
    claim.unresolved = [...new Set([...(claim.unresolved ?? []), id])].sort();
  }
  return { id };
}

/**
 * Closes a conflict.
 * - "decided": the claims in keep stay with their conditions; the others are dropped.
 * - "deferred": every affected claim is held with the reason "conflict deferred".
 * @param {import("../extract/progress.mjs").ExtractionProgressData} progress Graph progress.
 * @param {string} id Conflict id.
 * @param {{kind: "decided"|"deferred", text: string, keep?: string[]}} outcome The outcome.
 * @returns {{changed: string[]} | {refused: string}} Affected claims, or why it was refused.
 */
export function closeConflict(progress, id, outcome) {
  const conflict = progress.ambiguities[id];
  if (!conflict || conflict.kind !== "conflict") return { refused: `${id} is not a recorded conflict` };
  if (conflict.status !== "open") return { refused: `${id} is already closed` };
  if (!["decided", "deferred"].includes(outcome?.kind)) return { refused: "kind must be decided or deferred" };
  if (typeof outcome.text !== "string" || !outcome.text.trim()) return { refused: "the outcome needs text" };
  const keep = outcome.kind === "decided" ? (outcome.keep ?? []) : conflict.affects;
  const unknown = keep.filter((claim) => !conflict.affects.includes(claim));
  if (unknown.length) return { refused: `${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} not part of ${id}` };
  for (const claimId of conflict.affects) {
    const claim = progress.pendingProposals[claimId];
    if (!claim) continue;
    claim.unresolved = (claim.unresolved ?? []).filter((open) => open !== id);
    if (outcome.kind === "deferred") {
      claim.status = "held";
      claim.heldReason = `conflict deferred: ${outcome.text}`;
    } else if (!keep.includes(claimId)) {
      delete progress.pendingProposals[claimId];
      progress.dropped[claimId] = { ...claim, reason: `conflict ${id} decided: ${outcome.text}` };
    }
  }
  progress.ambiguities[id] = { ...conflict, status: "closed", outcome: { kind: outcome.kind, text: outcome.text, ...(outcome.kind === "decided" ? { keep: [...keep] } : {}) } };
  return { changed: [...conflict.affects] };
}
