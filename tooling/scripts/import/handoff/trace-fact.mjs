// The reader handoff for a repository export (C12, B10): what a fact rests on and the approval that covers it, read
// from the group repository alone.
import { ARCHITECTURE_TOPICS } from "../lib/architecture-topics.mjs";
import { factCause } from "../lib/evidence-carrier.mjs";
import { parseExtractPage } from "../lib/extract-page.mjs";
import { factsByKind } from "../lib/extract-report.mjs";
import { extractAtRevision, loadExtract, shownStatement } from "../lib/extract-store.mjs";
import { traceArtefact } from "./trace.mjs";
import { isDivisionDerived, parseGroupConfig } from "../lib/group-config.mjs";
import { NODE_INDEX_PATH, parseNodeIndex } from "../lib/division-evidence.mjs";
import { REVIEW_PATH, emptyReview, parseReview, shownReason } from "../lib/division-review.mjs";

/** @typedef {import("../lib/git.mjs").Git} Git A wrapper on the group repository. */
/** @typedef {import("../lib/gh.mjs").Gh} Gh A wrapper on GitHub. */
/** @typedef {import("../lib/extract-page.mjs").FactData} FactData One ExtractedFact. */
/** @typedef {import("../lib/extract-page.mjs").FactCitation} FactCitation A PathCitation. */
/** @typedef {import("../lib/extract-page.mjs").GapData} GapData One KnowledgeGap. */
/** @typedef {import("../lib/extract-store.mjs").ExtractData} ExtractData Everything in content/_repository/ at one revision. */
/** @typedef {import("../lib/repository-manifest.mjs").RepositoryManifest} RepositoryManifest The ExportManifest of a repository export. */

/**
 * @typedef {object} DivisionTrace Where a division-derived fact comes from (B16), read from the group repository at the revision.
 * @property {{repository: string, sourceId: string, commit: string, committedAt: string}} pin The DivisionPin.
 * @property {{iri: string, kind: string}[]} nodes The graph nodes recorded beside the fact.
 * @property {string[]} records The projection's record ids that gave the fact.
 * @property {string|null} correction The owner team's reason for correcting the fact, NO_REASON when none was given (B64), or null when it is not corrected.
 * @property {{ask: string|null, decidedOn: string|null}|null} correctionAsk Who to ask about the correction and when it was made (B65), or null when the fact is not corrected.
 * @property {string|null} confirmation The confirmation record the owner team published, or null.
 */

/**
 * Reads where a division-derived fact comes from at a revision (B16): the DivisionPin, the node index entry, and any correction or confirmation in the review record.
 * @param {{git: Git, revision: string, id: string}} input The wrapper, the revision and the fact's id.
 * @returns {Promise<DivisionTrace|null>} The trace, or null when the group config at the revision is not division-derived.
 */
async function divisionTrace({ git, revision, id }) {
  const configText = await git.show(revision, "confluence-import.json");
  let config = null;
  try {
    config = configText === null ? null : parseGroupConfig(configText);
  } catch {
    config = null;
  }
  if (!isDivisionDerived(config)) return null;
  const indexText = await git.show(revision, NODE_INDEX_PATH);
  const entry = indexText === null ? null : parseNodeIndex(indexText).facts[id] ?? null;
  const reviewText = await git.show(revision, REVIEW_PATH);
  const review = reviewText === null ? emptyReview() : parseReview(reviewText);
  const correction = review.corrections.find(({ factId }) => factId === id);
  const { repository, sourceId, commit, committedAt } = config.divisionEvidence;
  return {
    pin: { repository, sourceId, commit, committedAt },
    nodes: entry?.nodes ?? [],
    records: entry?.records ?? [],
    correction: correction ? shownReason(correction.reason) : null,
    correctionAsk: correction ? { ask: correction.ask, decidedOn: correction.decidedOn } : null,
    confirmation: review.confirmations.find(({ factId }) => factId === id)?.record ?? null,
  };
}

/**
 * Traces a fact for a reader (B10): its page, the approval that covers it, and its source. A statement that was withheld since the revision is not repeated (B69).
 * @param {{git: Git, gh: Gh, fact: string, revision?: string}} input Wrappers, the fact's id and the revision (default HEAD).
 * @returns {Promise<{fact: string, trace: import("./trace.mjs").ArtefactTrace, statement: string, repository: string, citations: FactCitation[], confirmation: string|null, superseded: FactData["superseded"], division: DivisionTrace|null}>} The trace; division is null unless the group config at the revision is division-derived (B16).
 * @throws {Error} "<id> is not a fact at <revision>".
 */
export async function traceFact({ git, gh, fact: id, revision = "HEAD" }) {
  const extract = await loadExtract(extractAtRevision(git, revision));
  const fact = extract?.facts.get(id);
  if (!fact) throw new Error(`${id} is not a fact at ${revision}`);
  const { citations, confirmation, superseded } = fact;
  const statement = shownStatement(fact, await loadExtract(extractAtRevision(git, "HEAD")));
  const trace = await traceArtefact({ git, gh, path: extract.pageOf.get(id), revision });
  return { fact: id, trace, statement, repository: extract.manifest.source.url, citations, confirmation, superseded, division: await divisionTrace({ git, revision, id }) };
}

/**
 * Summarises a repository export for a reader: where it read from, its totals and what it could not answer.
 * @param {ExtractData} extract The extract.
 * @returns {{source: RepositoryManifest["source"], totals: RepositoryManifest["totals"], factsByKind: {kind: string, facts: number}[], evidenceNotFound: string[], gaps: GapData[], disagreements: RepositoryManifest["disagreements"], unmatched: RepositoryManifest["unmatched"], notExported: {path: string, outcome: string, reason: string|null}[]}} The summary, with gaps in topic order.
 */
export function describeExtract({ manifest, facts, gaps }) {
  const { source, totals, evidenceNotFound, disagreements, unmatched, paths } = manifest;
  return {
    source, totals, factsByKind: factsByKind(facts.values()), evidenceNotFound, gaps: ARCHITECTURE_TOPICS.flatMap(({ id }) => gaps.get(id) ?? []), disagreements, unmatched,
    notExported: paths.filter(({ outcome }) => outcome !== "exported").map(({ path, outcome, reason }) => ({ path, outcome, reason })),
  };
}

/**
 * The source identity and the contents of an ExtractPage.
 * @param {string} text The page file.
 * @returns {{repository: string, commit: string, topic: string, page: number, gap: GapData|null, facts: string[]}} The details, with the facts' ids in page order.
 * @throws {Error} "line <n>: <what was expected>" for a page that the export did not write.
 */
export function describeExtractPage(text) {
  const { repository, commit, topic, page, gap, facts } = parseExtractPage(text).page;
  return { repository, commit, topic, page, gap, facts: facts.map(({ id }) => id) };
}

/**
 * @typedef {object} FactEvidence
 * @property {string} path The ExtractPage.
 * @property {[number, number]} lines The fact's lines at the Export revision.
 * @property {string} fact The fact's id.
 * @property {string} statement Its statement, or the notice when it was withheld since.
 * @property {string} repository The source's address.
 * @property {string} reviewedAt The source commit it was reviewed at.
 * @property {{path: string, commit: string, lines: [number, number], evidenceKind: string}[]} sources Its citations.
 */

/**
 * Whether the evidence of a term or claim has changed since it was reviewed (B37), read from the extract at the revision, without trusting that it was returned.
 * @typedef {{currentCommit: string, changes: {cause: string, reason: string, fact: string|null, reviewedAt: string|null, replacements: string[], sourceTerm: object|null}[]}} EvidenceState
 * currentCommit is the current export's source commit. changes is empty when nothing changed or everything is decided.
 */

/**
 * What a decision's evidence entry for a fact leads to (B10, B23).
 * @param {ExtractData|null} extract The extract at the decision's Export revision.
 * @param {ExtractData|null} current The extract now, because a statement that was withheld since is not repeated (B69).
 * @param {{path: string, fact: string, reviewedAt: string}} entry The evidence entry.
 * @returns {FactEvidence|null} The fact with its sources, or null when the extract does not hold it on that page.
 */
export function factEvidence(extract, current, { path, fact: id, reviewedAt }) {
  const fact = extract?.facts.get(id);
  if (!fact || extract.pageOf.get(id) !== path) return null;
  return {
    path, lines: extract.lineRanges.get(id), fact: id, statement: shownStatement(fact, current), repository: extract.manifest.source.url, reviewedAt,
    sources: fact.citations.map(({ path: source, commit, lines, evidenceKind }) => ({ path: source, commit, lines, evidenceKind })),
  };
}

/**
 * The state of what a decision rests on.
 * @param {{extract: ExtractData, basis: {fact?: string, reviewedAt?: string}[], others?: object[]}} input The extract now, the decision's evidence entries, and causes that rest on no fact (default none).
 * @returns {EvidenceState} The state.
 */
export function evidenceState({ extract, basis, others = [] }) {
  const onFacts = basis.filter(({ fact }) => fact).flatMap(({ fact, reviewedAt }) => {
    const cause = factCause(fact, extract.facts);
    return cause ? [{ ...cause, reviewedAt }] : [];
  });
  return { currentCommit: extract.manifest.source.commit, changes: [...onFacts, ...others.map((cause) => ({ ...cause, reviewedAt: null }))] };
}
