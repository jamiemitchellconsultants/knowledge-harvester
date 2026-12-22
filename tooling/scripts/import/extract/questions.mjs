// Ambiguities and follow-up questions (C11, B55, B51, B52). An ambiguity keeps its interpretations apart, each
// with passage-level evidence, and blocks acceptance of the proposals it affects until it is decided or
// deferred. A question keeps what prompted it, its evidence, why it matters and what it affects until it closes.
import { resolveFactCitations } from "../lib/fact-evidence.mjs";
import { allocateId } from "./progress.mjs";

const filled = (value) => typeof value === "string" && value.trim() !== "";
const hasRange = (citation) => typeof citation?.path === "string" && Array.isArray(citation.lines)
  && Number.isInteger(citation.lines[0]) && Number.isInteger(citation.lines[1]) && citation.lines[0] >= 1 && citation.lines[0] <= citation.lines[1];

/** Citations as they are recorded: with gaps, each one of an ExtractPage names its whole fact (B8). */
const recorded = (citations, gaps) => (gaps ? resolveFactCitations(citations, gaps) : { citations, problems: [] });

/**
 * Records a recognised ambiguity (B55): different meanings for one term, or uncertainty whether two terms are equivalent.
 * It needs at least two interpretations, each with a passage-level citation (U25).
 * Each affected offered proposal gets the id in unresolved.
 * @param {import("./progress.mjs").ExtractionProgressData} progress The record (changed in place unless refused).
 * @param {{term: string, interpretations: {meaning: string, passages: import("./proposals.mjs").Citation[]}[], affects: string[]}} input The ambiguity.
 * @param {Map<string, import("./batches.mjs").PageGaps>} [gaps] From pageGaps, with extractPageGaps; without it, no passage is resolved to a fact.
 * @returns {{id: string} | {refused: string}} The new "a-<n>" id, or why it was refused.
 */
export function addAmbiguity(progress, input, gaps) {
  if (!filled(input?.term)) return { refused: "an ambiguity needs the term it is about" };
  const interpretations = Array.isArray(input.interpretations) ? structuredClone(input.interpretations) : [];
  if (interpretations.length < 2) return { refused: "an ambiguity needs at least two interpretations" };
  for (const [index, interpretation] of interpretations.entries()) {
    if (!filled(interpretation?.meaning)) return { refused: `interpretation ${index + 1} needs a meaning` };
    const { citations: passages, problems } = recorded(Array.isArray(interpretation.passages) ? interpretation.passages : [], gaps);
    if (problems.length) return { refused: `interpretation ${index + 1}: ${problems.join("; ")}` };
    if (passages.length === 0 || !passages.every(hasRange)) {
      return { refused: `interpretation ${index + 1} needs passages, each a page path with a line range [start, end]` };
    }
    interpretation.passages = passages;
  }
  const affects = Array.isArray(input.affects) ? input.affects : [];
  for (const id of affects) {
    if (progress.accepted[id]) return { refused: `${id} is already accepted; reopen it by dropping and re-offering` };
    if (!progress.pendingProposals[id]) return { refused: `${id} is not an offered proposal` };
  }
  const id = allocateId(progress, "a");
  progress.ambiguities[id] = { id, status: "open", term: input.term, interpretations, affects: [...affects] };
  for (const affected of affects) {
    const proposal = progress.pendingProposals[affected];
    proposal.unresolved = [...new Set([...(proposal.unresolved ?? []), id])].sort();
  }
  return { id };
}

/**
 * Closes an ambiguity with the owner team's decision or deferral. Affected proposals drop the id from unresolved; a decision is copied into each proposal's pending ambiguityResolutions, applied when it is accepted.
 * A deferral is recorded as "Deferred: <text>", which publishing turns into a limitation.
 * @param {import("./progress.mjs").ExtractionProgressData} progress The record.
 * @param {string} id The ambiguity.
 * @param {{kind: "decided"|"deferred", text: string}} outcome The decision or the deferral reason.
 * @returns {{changed: string[]} | {refused: string}} Affected proposal ids, or why it was refused.
 */
export function closeAmbiguity(progress, id, outcome) {
  const ambiguity = progress.ambiguities[id];
  if (!ambiguity) return { refused: `${id} is not a recorded ambiguity` };
  if (ambiguity.status !== "open") return { refused: `${id} is already ${ambiguity.status}` };
  if (outcome?.kind !== "decided" && outcome?.kind !== "deferred") return { refused: "an ambiguity closes as decided or deferred" };
  if (!filled(outcome.text)) return { refused: `a ${outcome.kind} ambiguity needs the text of the ${outcome.kind === "decided" ? "decision" : "deferral"}` };
  ambiguity.status = outcome.kind;
  ambiguity.outcome = outcome.text;
  const decision = outcome.kind === "decided" ? outcome.text : `Deferred: ${outcome.text}`;
  const changed = [];
  for (const affected of ambiguity.affects) {
    const proposal = progress.pendingProposals[affected];
    if (!proposal) continue;
    proposal.unresolved = (proposal.unresolved ?? []).filter((open) => open !== id);
    proposal.ambiguityResolutions = [...(proposal.ambiguityResolutions ?? []), { ambiguity: id, decision }];
    changed.push(affected);
  }
  return { changed };
}

/**
 * Records a question marked for follow-up (B51).
 * It needs: the question; what prompted it; the supporting passages; why the answer is needed; and the affected proposals or claims. expertRequest is optional.
 * @param {import("./progress.mjs").ExtractionProgressData} progress The record.
 * @param {{question: string, prompt: string, evidence: import("./proposals.mjs").Citation[], why: string, affects: string[], expertRequest?: string}} input The question.
 * @param {Map<string, import("./batches.mjs").PageGaps>} [gaps] From pageGaps, with extractPageGaps; without it, no evidence is resolved to a fact.
 * @returns {{id: string} | {refused: string}} The new "q-<n>" id, or the missing fields.
 */
export function addQuestion(progress, input, gaps) {
  const missing = [
    ["question", filled(input?.question)],
    ["prompt", filled(input?.prompt)],
    ["evidence", Array.isArray(input?.evidence) && input.evidence.length > 0 && input.evidence.every((c) => typeof c?.path === "string")],
    ["why", filled(input?.why)],
    ["affects", Array.isArray(input?.affects) && input.affects.length > 0],
  ].filter(([, ok]) => !ok).map(([field]) => field);
  if (missing.length) return { refused: `Missing: ${missing.join(", ")}` };
  const unknown = input.affects.find((id) => !progress.pendingProposals[id] && !progress.accepted[id]);
  if (unknown) return { refused: `${unknown} is not an offered or accepted proposal` };
  if (input.expertRequest !== undefined && !filled(input.expertRequest)) return { refused: "expertRequest, when given, must be a link or reference" };
  const { citations: evidence, problems } = recorded(input.evidence, gaps);
  if (problems.length) return { refused: `evidence: ${problems.join("; ")}` };
  const id = allocateId(progress, "q");
  progress.openQuestions[id] = {
    id,
    status: "open",
    question: input.question,
    prompt: input.prompt,
    evidence: structuredClone(evidence),
    why: input.why,
    affects: [...input.affects],
    ...(input.expertRequest !== undefined ? { expertRequest: input.expertRequest } : {}),
  };
  return { id };
}

/**
 * Closes a question as resolved or deferred, moving it to closedQuestions (B52).
 * @param {import("./progress.mjs").ExtractionProgressData} progress The record.
 * @param {string} id The question.
 * @param {{kind: "resolved"|"deferred", text: string}} outcome The resolution or the deferral.
 * @returns {{changed: string[]} | {refused: string}} The question id, or why it was refused.
 */
export function closeQuestion(progress, id, outcome) {
  const question = progress.openQuestions[id];
  if (!question) return { refused: `${id} is not an open question` };
  if (outcome?.kind !== "resolved" && outcome?.kind !== "deferred") return { refused: "a question closes as resolved or deferred" };
  if (!filled(outcome.text)) return { refused: `a ${outcome.kind} question needs the text of the ${outcome.kind === "resolved" ? "resolution" : "deferral"}` };
  delete progress.openQuestions[id];
  progress.closedQuestions[id] = { ...question, status: outcome.kind, outcome: outcome.text };
  return { changed: [id] };
}
