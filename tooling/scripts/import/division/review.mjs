// tooling/scripts/import/division/review.mjs
// The owner team's decisions about division-derived facts (B61, B64, B66, ADR 0017, ADR 0018). Each is checked against the published
// extract before it is recorded, and the export publishes it in an Export pull request.
import { REVIEW_PATH, askNote, noteProblem, readNote, shownReason } from "../lib/division-review.mjs";
import { pageLink } from "../lib/extract-page.mjs";
import { displayField } from "../lib/safe-text.mjs";
import { keyOfFact } from "./mapper.mjs";

/** @typedef {{kind: "correct", factId: string, reason: string|null, ask?: string|null} | {kind: "confirm", factId: string, record: string} | {kind: "exclude", path: string, reason: string|null, ask?: string|null} | {kind: "include", path: string}} ReviewChange One owner team decision that a subcommand asks for (B61, B64, B66). A null or blank reason means that none was given. ask names someone else to ask, or is null or absent for the member (B65). */

/** What the stage report adds when a decision has no reason, so that the member can still give one (B64, B66). */
export const ADD_REASON = "To give a reason, run the same command again with --reason.";

/** What the member gave with --reason and --ask, as it is recorded, or the first problem. */
function decisionNotes({ reason, ask = null }) {
  const [why, who] = [readNote(reason, "--reason"), readNote(ask, "--ask")];
  return { reason: why.note, ask: who.note, problem: why.problem ?? who.problem };
}

/** The member's account as it may be recorded, or null when it is not known or looks like it holds a secret. */
function recordable(account) {
  const { note, problem } = readNote(account, "account");
  return problem ? null : note;
}

/** The entry to record: the earlier one with the new reason, or a new one that says who to ask and when (B65). */
const entryOf = ({ earlier, subject, reason, ask, account, today }) => (earlier ? { ...earlier, reason } : { ...subject, reason, ask: ask ?? recordable(account), decidedOn: today });

/** What the stage report says of a recorded decision: its reason, who the reviewers will be told to ask, and how to add a missing reason. */
function decisionSummary(what, entry, { earlier, ask }) {
  const kept = earlier && ask !== null && ask !== earlier.ask ? " Who to ask stays as it was first recorded." : "";
  return `${what}: ${shownReason(entry.reason)} The pull request says: ${askNote(entry, displayField)}.${kept}${entry.reason === null ? ` ${ADD_REASON}` : ""}`;
}

/** The refusal of a decision that is already recorded and brings no other reason. */
const nothingNew = (what, { reason }) => ({ refused: `${what} in ${REVIEW_PATH}. Nothing was written. To ${reason === null ? "give a" : "change its"} reason, run the command again with --reason.` });

/**
 * Adds one owner team decision to the review record, checked against the published extract (B61, B64, B66). It writes nothing.
 * correct: the fact must be in the published extract and not superseded; the correction records the fact's id, its key, the reason as readNote reads it, or null when none was given, who to ask (the name the member gave, otherwise their account) and the date (B65). A reason or a name that holds a suspected secret is refused. A fact that is already corrected in the record keeps who to ask and the date, and gets the new reason; without a new reason nothing changes (B64, B65).
 * confirm: the fact must be current, not confirmed and not corrected in the record, and the record an https link of at most 500 characters with no suspected secret and no user information; the confirmation records the fact's id, its key and the link as pageLink writes it, so that the extract page can hold it (B61).
 * exclude: the path must be one the published manifest lists and the reason is as for a correction; a path that is already excluded keeps its entry and gets the new reason, also after its Export pull request merged; include: the path must be excluded, and its exclusion is removed (B66).
 * @param {{review: import("../lib/division-review.mjs").DivisionReview, published: import("../lib/extract-store.mjs").ExtractData|null, change: ReviewChange, account?: string|null, today?: string|null}} input The record that holds now, which is the one under review when an export is, the published extract, the decision, the member's account (default null, not known), and the date as YYYY-MM-DD in UTC (default null).
 * @returns {{review: import("../lib/division-review.mjs").DivisionReview, summary: string} | {refused: string}} The new record and one sentence on what it records, or why it cannot be recorded.
 */
export function applyReviewChange({ review, published, change, account = null, today = null }) {
  if (!published) return { refused: "This group has no approved division export yet, so there is nothing to decide about. Nothing was written." };
  const corrected = (id) => review.corrections.some(({ factId }) => factId === id);
  if (change.kind === "correct") {
    const { reason, ask, problem } = decisionNotes(change);
    if (problem) return { refused: `The correction cannot be recorded: ${problem}. Nothing was written.` };
    const fact = published.facts.get(change.factId);
    if (!fact) return { refused: `${displayField(change.factId)} is not a fact of the approved extract. Nothing was written.` };
    if (fact.superseded) return { refused: `${fact.id} is already superseded (${fact.superseded.cause}), so it cannot be corrected. Nothing was written.` };
    const earlier = review.corrections.find(({ factId }) => factId === fact.id);
    if (earlier && (reason === null || reason === earlier.reason)) return nothingNew(`${fact.id} is already corrected`, earlier);
    const entry = entryOf({ earlier, subject: { factId: fact.id, key: keyOfFact(fact) }, reason, ask, account, today });
    return { review: { ...review, corrections: [...review.corrections.filter((each) => each !== earlier), entry] }, summary: decisionSummary(`${fact.id} is corrected`, entry, { earlier, ask }) };
  }
  if (change.kind === "confirm") {
    const record = pageLink(change.record);
    const problem = noteProblem(change.record, "--record") ?? (record === null ? "--record must be an https link without user information to the record of who confirmed it" : null);
    if (problem) return { refused: `The confirmation cannot be recorded: ${problem}. Nothing was written.` };
    const fact = published.facts.get(change.factId);
    if (!fact) return { refused: `${displayField(change.factId)} is not a fact of the approved extract. Nothing was written.` };
    if (fact.superseded) return { refused: `${fact.id} is superseded (${fact.superseded.cause}), so it cannot be confirmed. Nothing was written.` };
    if (corrected(fact.id)) return { refused: `${fact.id} is corrected in ${REVIEW_PATH}, so it cannot be confirmed. Nothing was written.` };
    if (fact.confirmation || review.confirmations.some(({ factId }) => factId === fact.id)) return { refused: `${fact.id} is already confirmed. Nothing was written.` };
    return { review: { ...review, confirmations: [...review.confirmations, { factId: fact.id, key: keyOfFact(fact), record }] }, summary: `${fact.id} is confirmed: ${record}` };
  }
  if (change.kind === "exclude" || change.kind === "include") {
    const listed = published.manifest.paths.some(({ path }) => path === change.path);
    const earlier = review.exclusions.find(({ path }) => path === change.path);
    if (change.kind === "include") {
      if (!earlier) return { refused: `${displayField(change.path)} is not excluded. Nothing was written.` };
      return { review: { ...review, exclusions: review.exclusions.filter(({ path }) => path !== change.path) }, summary: `${displayField(change.path)} is included again` };
    }
    const { reason, ask, problem } = decisionNotes(change);
    if (problem) return { refused: `The exclusion cannot be recorded: ${problem}. Nothing was written.` };
    if (!listed) return { refused: `${displayField(change.path)} is not an evidence file of the approved extract. Nothing was written.` };
    if (earlier && (reason === null || reason === earlier.reason)) return nothingNew(`${displayField(change.path)} is already excluded`, earlier);
    const entry = entryOf({ earlier, subject: { path: change.path }, reason, ask, account, today });
    return { review: { ...review, exclusions: [...review.exclusions.filter((each) => each !== earlier), entry] }, summary: decisionSummary(`${displayField(change.path)} is excluded`, entry, { earlier, ask }) };
  }
  throw new TypeError(`unknown review change: ${change.kind}`);
}
