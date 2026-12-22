import { ARCHITECTURE_TOPICS, topicOf } from "../lib/architecture-topics.mjs";
import { quoted, textProblem } from "./wording.mjs";

/** @typedef {import("./progress.mjs").RepositoryProgress} RepositoryProgress The saved export. */

// Not finding something says nothing about the system, so a gap may say what no file mentions, but not what does not exist.
const CLAIMS_ABSENCE = new RegExp([
  /\bthere (is|are|was|were) no\b/,
  /\b(system|application|service|source|repository|code)s? (ha(s|ve|d) no|do(es)? not|do(es)?n['’]t|lacks?|is not|are not|isn['’]t|aren['’]t|never|cannot|can['’]t)\b/,
  /\bno [\w -]{1,60} (exists?|(is|are) (used|made|configured|implemented|provided|supported))\b/,
  /\b(is|are) not (used|made|configured|implemented|provided|supported)\b/,
].map(({ source }) => source).join("|"), "i");

function currentFact(progress, topic) {
  return Object.values(progress.facts).find((fact) => fact.topic === topic && !fact.superseded);
}

/**
 * Records or replaces the gap for a topic (B51). Refused when: the topic is unknown; examined is empty or not one line; it holds a suspected secret; it claims that the system lacks something; or the topic has a fact that is not superseded.
 * @param {RepositoryProgress} progress The record.
 * @param {{topic: string, examined: string}} input The gap.
 * @returns {{refused: string} | {recorded: string}} The topic, or why not.
 */
export function recordGap(progress, input) {
  const { topic, examined } = input ?? {};
  if (!topicOf(topic)) return { refused: `${quoted(topic)} is not a topic` };
  const problem = textProblem(examined);
  if (problem) return { refused: `examined: ${problem}; say what was examined` };
  if (CLAIMS_ABSENCE.test(examined)) {
    return { refused: "examined: not finding something is not proof that the system lacks it; say only what was examined" };
  }
  const fact = currentFact(progress, topic);
  if (fact) return { refused: `${topic} already has a fact (${fact.id})` };
  progress.gaps[topic] = { topic, examined: examined.trim() };
  return { recorded: topic };
}

/**
 * The topics with neither a current fact nor a gap, in list order.
 * @param {RepositoryProgress} progress The record.
 * @returns {string[]} Topic ids.
 */
export function unansweredTopics(progress) {
  return ARCHITECTURE_TOPICS.map(({ id }) => id).filter((id) => !progress.gaps[id] && !currentFact(progress, id));
}

/**
 * Removes the gap of every topic that has a current fact, because a topic has one or the other (B51).
 * @param {RepositoryProgress} progress The record (changed in place).
 * @returns {void}
 */
export function removeAnsweredGaps(progress) {
  for (const topic of Object.keys(progress.gaps)) if (currentFact(progress, topic)) delete progress.gaps[topic];
}
