// tooling/scripts/import/division/review.mjs
// The owner team's decisions about division-derived facts (B60, ADR 0017, ADR 0018). Each is checked against the published
// extract before it is recorded, and the export publishes it in an Export pull request.
import { REVIEW_PATH, noteProblem } from "../lib/division-review.mjs";
import { displayField } from "../lib/safe-text.mjs";
import { keyOfFact } from "./mapper.mjs";

/** @typedef {{kind: "correct", factId: string, reason: string} | {kind: "confirm", factId: string, record: string} | {kind: "exclude", path: string, reason: string} | {kind: "include", path: string}} ReviewChange One owner team decision that a subcommand asks for (B60, B61, B62). */

/**
 * Adds one owner team decision to the review record, checked against the published extract (B60, B61, B62). It writes nothing.
 * correct: the fact must be in the published extract, not superseded and not corrected in the record yet, and the reason one line of 1 to 500 characters with no suspected secret; the correction records the fact's id, its key and the reason.
 * confirm: the fact must be current, not confirmed and not corrected in the record, and the record an https link of at most 500 characters with no suspected secret; the confirmation records the fact's id, its key and the link (B61).
 * exclude: the path must be one the published manifest lists and not excluded yet, and the reason as for a correction; include: the path must be excluded, and its exclusion is removed (B62).
 * @param {{review: import("../lib/division-review.mjs").DivisionReview, published: import("../lib/extract-store.mjs").ExtractData|null, change: ReviewChange}} input The record that holds now, which is the one under review when an export is, the published extract, and the decision.
 * @returns {{review: import("../lib/division-review.mjs").DivisionReview, summary: string} | {refused: string}} The new record and one sentence on what it records, or why it cannot be recorded.
 */
export function applyReviewChange({ review, published, change }) {
  if (!published) return { refused: "This group has no approved division export yet, so there is nothing to decide about. Nothing was written." };
  const corrected = (id) => review.corrections.some(({ factId }) => factId === id);
  if (change.kind === "correct") {
    const problem = noteProblem(change.reason, "--reason");
    if (problem) return { refused: `The correction cannot be recorded: ${problem}. Nothing was written.` };
    const fact = published.facts.get(change.factId);
    if (!fact) return { refused: `${displayField(change.factId)} is not a fact of the approved extract. Nothing was written.` };
    if (fact.superseded) return { refused: `${fact.id} is already superseded (${fact.superseded.cause}), so it cannot be corrected. Nothing was written.` };
    if (corrected(fact.id)) return { refused: `${fact.id} is already corrected in ${REVIEW_PATH}. Nothing was written.` };
    return { review: { ...review, corrections: [...review.corrections, { factId: fact.id, key: keyOfFact(fact), reason: change.reason }] }, summary: `${fact.id} is corrected: ${change.reason}` };
  }
  if (change.kind === "confirm") {
    const problem = noteProblem(change.record, "--record") ?? (/^https:\/\/\S+$/.test(change.record) ? null : "--record must be an https link to the record of who confirmed it");
    if (problem) return { refused: `The confirmation cannot be recorded: ${problem}. Nothing was written.` };
    const fact = published.facts.get(change.factId);
    if (!fact) return { refused: `${displayField(change.factId)} is not a fact of the approved extract. Nothing was written.` };
    if (fact.superseded) return { refused: `${fact.id} is superseded (${fact.superseded.cause}), so it cannot be confirmed. Nothing was written.` };
    if (corrected(fact.id)) return { refused: `${fact.id} is corrected in ${REVIEW_PATH}, so it cannot be confirmed. Nothing was written.` };
    if (fact.confirmation || review.confirmations.some(({ factId }) => factId === fact.id)) return { refused: `${fact.id} is already confirmed. Nothing was written.` };
    return { review: { ...review, confirmations: [...review.confirmations, { factId: fact.id, key: keyOfFact(fact), record: change.record }] }, summary: `${fact.id} is confirmed: ${change.record}` };
  }
  if (change.kind === "exclude" || change.kind === "include") {
    const listed = published.manifest.paths.some(({ path }) => path === change.path);
    const excluded = review.exclusions.some(({ path }) => path === change.path);
    if (change.kind === "include") {
      if (!excluded) return { refused: `${displayField(change.path)} is not excluded. Nothing was written.` };
      return { review: { ...review, exclusions: review.exclusions.filter(({ path }) => path !== change.path) }, summary: `${displayField(change.path)} is included again` };
    }
    const problem = noteProblem(change.reason, "--reason");
    if (problem) return { refused: `The exclusion cannot be recorded: ${problem}. Nothing was written.` };
    if (!listed) return { refused: `${displayField(change.path)} is not an evidence file of the approved extract. Nothing was written.` };
    if (excluded) return { refused: `${displayField(change.path)} is already excluded. Nothing was written.` };
    return { review: { ...review, exclusions: [...review.exclusions, { path: change.path, reason: change.reason }] }, summary: `${displayField(change.path)} is excluded: ${change.reason}` };
  }
  throw new TypeError(`unknown review change: ${change.kind}`);
}
