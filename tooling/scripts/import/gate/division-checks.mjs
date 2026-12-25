// tooling/scripts/import/gate/division-checks.mjs
// What only a division Export pull request is checked for (ADR 0018), from the group repository alone.
import { parseDivisionLines, parseNodeIndex, NODE_INDEX_PATH } from "../lib/division-evidence.mjs";
import { GRAPH_DROPPED, REVIEW_PATH, ReviewError, emptyReview, parseReview, shownReason } from "../lib/division-review.mjs";
import { byFactNumber } from "../lib/extract-changes.mjs";
import { displayField } from "../lib/safe-text.mjs";

/**
 * Where the review record and the extract disagree about the owner team's decisions, in both directions (B50, B61, B64, B66). A decision without a reason shows NO_REASON.
 * The record must show in the extract, and the extract may show no decision that the record does not hold: otherwise a correction taken out of the record would stay in force for this pull request, and the next export would publish the same statement again as a new fact.
 * A fact that the export itself superseded as corrected, with GRAPH_DROPPED, needs no correction in the record.
 */
function reviewProblems(review, extract) {
  const problems = [];
  const facts = [...extract.facts.values()].sort(byFactNumber);
  for (const { factId, reason } of review.corrections) {
    const fact = extract.facts.get(factId);
    if (!fact) problems.push(`${REVIEW_PATH} corrects ${factId}, which is not in the extract.`);
    else if (fact.superseded?.cause !== "corrected" || fact.superseded.reason !== shownReason(reason)) problems.push(`${REVIEW_PATH} corrects ${factId}, but the extract does not show it superseded as corrected with the recorded reason.`);
  }
  const corrected = new Set(review.corrections.map(({ factId }) => factId));
  for (const { id, superseded } of facts) {
    if (superseded?.cause === "corrected" && superseded.reason !== GRAPH_DROPPED && !corrected.has(id)) problems.push(`${id} is superseded as corrected in the extract, but ${REVIEW_PATH} records no correction of it.`);
  }
  for (const { factId, record } of review.confirmations) {
    const fact = extract.facts.get(factId);
    if (fact && !fact.superseded && fact.confirmation !== record) problems.push(`${REVIEW_PATH} confirms ${factId}, but the extract does not show that confirmation.`);
  }
  const confirmed = new Set(review.confirmations.map(({ factId }) => factId));
  for (const { id, superseded, confirmation } of facts) {
    if (!superseded && confirmation && !confirmed.has(id)) problems.push(`${id} is confirmed in the extract, but ${REVIEW_PATH} records no confirmation of it.`);
  }
  const excluded = new Map(review.exclusions.map(({ path, reason }) => [path, shownReason(reason)]));
  for (const entry of extract.manifest.paths) {
    if (entry.outcome === "excluded" && excluded.get(entry.path) !== entry.reason) problems.push(`${displayField(entry.path)} is excluded in the manifest, but ${REVIEW_PATH} does not exclude it with that reason.`);
    if (entry.outcome !== "excluded" && excluded.has(entry.path)) problems.push(`${REVIEW_PATH} excludes ${displayField(entry.path)}, but the manifest lists it as ${entry.outcome}.`);
  }
  return problems;
}

/**
 * The checks that only a division Export pull request has (ADR 0018, 03-architecture.md Gate checks): the body has exactly one division line; it agrees with the head's divisionEvidence (repository, sourceId, commit) and with the manifest's source (url, commit); the review record, when present, is exactly version 1 or 2, and every correction it records shows in the extract as a fact superseded with corrected and the same reason, or NO_REASON when none was given (B64), every confirmation of a current fact shows its link (B61), and each exclusion matches an excluded path in the manifest with the same reason, or NO_REASON (B66); the extract shows no owner team decision that the record does not hold, so every fact superseded as corrected, other than with GRAPH_DROPPED (B50), has a correction in it, and every current fact that shows a confirmation has one, where a missing record counts as one with no decisions; and the node index parses and has exactly one entry for every fact that is not superseded.
 * @param {{extract: import("../lib/extract-store.mjs").ExtractData, settings: import("../lib/group-config.mjs").DivisionEvidenceSettings|null, body: string|null, nodeIndexText: string|null, reviewText: string|null}} input The head's extract, divisionEvidence, pull request body, node index text and review record text (null when absent).
 * @returns {string[]} Problems, in the order above.
 */
export function checkDivisionExport({ extract, settings, body, nodeIndexText, reviewText }) {
  const problems = [];
  const lines = parseDivisionLines(body);
  if (!lines.length) problems.push("The pull request body has no division line.");
  else if (lines.length > 1) problems.push("The pull request body has more than one division line.");
  else if (!settings) problems.push("confluence-import.json has no divisionEvidence section at the head commit.");
  else {
    const [line] = lines, { source } = extract.manifest;
    if (line.repository !== settings.repository) problems.push("The division line's repository is not divisionEvidence.repository.");
    if (line.commit !== settings.commit) problems.push("The division line's commit is not divisionEvidence.commit.");
    if (line.sourceId !== settings.sourceId) problems.push("The division line's source is not divisionEvidence.sourceId.");
    if (line.sourceUrl !== source.url) problems.push("The division line's source repository is not the manifest's source.");
    if (line.sourceCommit !== source.commit) problems.push("The division line's source commit is not the manifest's commit.");
  }
  try {
    problems.push(...reviewProblems(reviewText === null ? emptyReview() : parseReview(reviewText), extract));
  } catch (error) {
    if (!(error instanceof ReviewError)) throw error;
    problems.push(`${REVIEW_PATH} cannot be read: ${error.problems.join("; ")}.`);
  }
  if (nodeIndexText === null) return [...problems, `${NODE_INDEX_PATH} is missing at the head commit.`];
  let index;
  try {
    index = parseNodeIndex(nodeIndexText);
  } catch (error) {
    return [...problems, `${NODE_INDEX_PATH} cannot be read: ${error.message}.`];
  }
  const current = [...extract.facts.values()].filter(({ superseded }) => !superseded).map(({ id }) => id);
  for (const id of current) if (!index.facts[id]) problems.push(`${NODE_INDEX_PATH} has no entry for ${id}.`);
  for (const id of Object.keys(index.facts)) if (!current.includes(id)) problems.push(`${NODE_INDEX_PATH} has an entry for ${id}, which is not a current fact.`);
  return problems;
}
