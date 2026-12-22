// tooling/scripts/import/gate/division-checks.mjs
// What only a division Export pull request is checked for (ADR 0018), from the group repository alone.
import { parseDivisionLines, parseNodeIndex, NODE_INDEX_PATH } from "../lib/division-evidence.mjs";
import { REVIEW_PATH, ReviewError, parseReview } from "../lib/division-review.mjs";
import { displayField } from "../lib/safe-text.mjs";

/** What the review record's corrections say that the extract does not show (B60). */
function reviewProblems(review, extract) {
  const problems = [];
  for (const { factId, reason } of review.corrections) {
    const fact = extract.facts.get(factId);
    if (!fact) problems.push(`${REVIEW_PATH} corrects ${factId}, which is not in the extract.`);
    else if (fact.superseded?.cause !== "corrected" || fact.superseded.reason !== reason) problems.push(`${REVIEW_PATH} corrects ${factId}, but the extract does not show it superseded as corrected with the recorded reason.`);
  }
  for (const { factId, record } of review.confirmations) {
    const fact = extract.facts.get(factId);
    if (fact && !fact.superseded && fact.confirmation !== record) problems.push(`${REVIEW_PATH} confirms ${factId}, but the extract does not show that confirmation.`);
  }
  const excluded = new Map(review.exclusions.map(({ path, reason }) => [path, reason]));
  for (const entry of extract.manifest.paths) {
    if (entry.outcome === "excluded" && excluded.get(entry.path) !== entry.reason) problems.push(`${displayField(entry.path)} is excluded in the manifest, but ${REVIEW_PATH} does not exclude it with that reason.`);
    if (entry.outcome !== "excluded" && excluded.has(entry.path)) problems.push(`${REVIEW_PATH} excludes ${displayField(entry.path)}, but the manifest lists it as ${entry.outcome}.`);
  }
  return problems;
}

/**
 * The checks that only a division Export pull request has (ADR 0018, 03-architecture.md Gate checks): the body has exactly one division line; it agrees with the head's divisionEvidence (repository, sourceId, commit) and with the manifest's source (url, commit); the review record, when present, is exactly version 1, and every correction it records shows in the extract as a fact superseded with corrected and the same reason, every confirmation of a current fact shows its link (B61), and each exclusion matches an excluded path in the manifest with the same reason (B62); and the node index parses and has exactly one entry for every fact that is not superseded.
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
  if (reviewText !== null) {
    try {
      problems.push(...reviewProblems(parseReview(reviewText), extract));
    } catch (error) {
      if (!(error instanceof ReviewError)) throw error;
      problems.push(`${REVIEW_PATH} cannot be read: ${error.problems.join("; ")}.`);
    }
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
