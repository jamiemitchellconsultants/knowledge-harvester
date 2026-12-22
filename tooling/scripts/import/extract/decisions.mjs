// ReviewDecision records for accepted terms (C11, B53): why each term was accepted, the evidence it rests on at
// the approved Export revision, its material limitations, how each ambiguity was resolved, and any discussion.
import { MANIFEST_PATH } from "../lib/confluence-manifest.mjs";
import { DECISIONS_FILES } from "../lib/decision-files.mjs";
import { REPOSITORY_MANIFEST_PATH } from "../lib/repository-manifest.mjs";
import { sourceTermAddress } from "../lib/reused-terms.mjs";
import { copyCitation } from "./proposals.mjs";

/** Re-exported from lib/decision-files.mjs, where the handoff reads it in every scope. */
export { DECISIONS_FILES };

/**
 * @typedef {object} VocabularyDecision
 * @property {string} term The term's canonical name.
 * @property {string} [reuses] For a ReusedTerm, the full address of the source's term.
 * @property {string} decisionReference "vocabulary/<term>"; the published revision is the merge commit that introduced this entry, found from history.
 * @property {string} rationale Why the owner team accepted it.
 * @property {import("./proposals.mjs").Citation[]} evidenceBasis The ontology's ReviewDecision evidenceBasis: the supporting exported pages and line ranges. For a term, every entry's basis is the exported documentation, so it is not repeated per entry. An entry that rests on an ExtractedFact also has its id and, as reviewedAt, the source commit it was reviewed at. A claim's entries carry an explicit basis.
 * @property {string[]} limitations Material evidence limitations: gaps of supporting pages and deferred ambiguities.
 * @property {{ambiguity: string, decision: string}[]} ambiguityResolutions How each ambiguity affecting it was resolved.
 * @property {string} [discussion] Link to the specific pull request comment used as part of the record.
 */

/**
 * The last commit on a ref that changed either export's manifest (ADR 0011). When the two exports were merged from separate branches, that is the merge that brought them together, so everything exported is there.
 * @param {import("../lib/git.mjs").Git} git Wrapper.
 * @param {string} ref A ref, such as "origin/main".
 * @returns {Promise<string>} Full SHA, or "" when neither manifest has history there.
 */
export async function latestExportRevision(git, ref) {
  return git.run("log", "-1", "--format=%H", ref, "--", MANIFEST_PATH, REPOSITORY_MANIFEST_PATH);
}

/**
 * The export revision that evidence refers to: the last commit on the default branch that changed either manifest (ADR 0011).
 * @param {import("../lib/git.mjs").Git} git Wrapper.
 * @param {string} ref The default branch ref, such as "origin/main".
 * @returns {Promise<string>} Full SHA.
 * @throws {Error} When neither manifest has history on that ref (Export not merged).
 */
export async function approvedExportRevision(git, ref) {
  const revision = await latestExportRevision(git, ref);
  if (!revision) throw new Error(`${MANIFEST_PATH} has no history on ${ref}: the Export pull request has not merged`);
  return revision;
}

const DEFERRED = /^Deferred: ([\s\S]*)$/;

/**
 * Builds the vocabulary decision record (B53).
 * A "Deferred: <text>" ambiguity resolution becomes the limitation "Ambiguity <id> deferred: <text>"; only decided ones stay in ambiguityResolutions.
 * @param {{accepted: import("./proposals.mjs").TermProposalData[], exportRevision: string}} input Accepted terms and the export revision.
 * @returns {{schemaVersion: 1, phase: "Vocabulary", exportRevision: string, decisions: VocabularyDecision[]}} Decisions sorted by term.
 */
export function buildVocabularyDecisions({ accepted, exportRevision }) {
  const decisions = accepted.map((term) => {
    const decision = term.decision ?? { rationale: "", limitations: [], ambiguityResolutions: [] };
    const resolutions = decision.ambiguityResolutions ?? [];
    const deferred = resolutions.filter((r) => DEFERRED.test(r.decision))
      .map((r) => `Ambiguity ${r.ambiguity} deferred: ${DEFERRED.exec(r.decision)[1]}`);
    return {
      term: term.canonicalName,
      ...(term.reuses ? { reuses: sourceTermAddress({ name: term.canonicalName, namespace: term.reuses.namespace }) } : {}),
      decisionReference: `vocabulary/${term.canonicalName}`,
      rationale: decision.rationale,
      evidenceBasis: (term.supportingPages ?? []).map(copyCitation),
      limitations: [...(decision.limitations ?? []), ...deferred],
      ambiguityResolutions: resolutions.filter((r) => !DEFERRED.test(r.decision)).map((r) => ({ ambiguity: r.ambiguity, decision: r.decision })),
      ...(decision.discussion ? { discussion: decision.discussion } : {}),
    };
  }).sort((a, b) => (a.term < b.term ? -1 : a.term > b.term ? 1 : 0));
  return { schemaVersion: 1, phase: "Vocabulary", exportRevision, decisions };
}
