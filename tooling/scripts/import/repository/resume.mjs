import { ARCHITECTURE_TOPICS } from "../lib/architecture-topics.mjs";
import { byFactNumber } from "../lib/extract-changes.mjs";
import { displayField } from "./batches.mjs";
import { factKind } from "./facts.mjs";
import { unansweredTopics } from "./gaps.mjs";
import { runCounts } from "./start.mjs";

/** @typedef {import("./progress.mjs").RepositoryProgress} RepositoryProgress The saved export. */

const section = (title, items) => `### ${title}\n\n${items.length ? items.map((item) => "- " + item).join("\n") : "None."}`;

function offeredLine(fact) {
  const cited = fact.citations.map(({ path, lines, evidenceKind }) => `${displayField(path)} lines ${lines[0]}–${lines[1]} (${evidenceKind})`);
  const notes = [`counts as ${factKind(fact)}`, `cites ${cited.join(", ")}`];
  if (fact.reference.found !== null) {
    notes.push(`${fact.reference.found ? "other files refer" : "nothing else in the selection was found to refer"} to ${fact.reference.names.map(displayField).join(", ")}`);
  }
  return `${fact.id} (${fact.topic}): ${displayField(fact.statement)} [${notes.join("; ")}]`;
}

/** A superseded fact that a replacement may name, with what it said and where. */
function supersededLine({ id, topic, statement, citations, superseded }, replacements) {
  const cited = citations.map(({ path, lines }) => `${displayField(path)} lines ${lines[0]}–${lines[1]}`).join(", ");
  const replaced = replacements.length ? `; replaced by ${replacements.join(", ")}` : "";
  return `${id} (${topic}), ${superseded.cause}: ${displayField(superseded.reason)} [it said: ${displayField(statement)}; it cited ${cited}${replaced}]`;
}

/**
 * Tells the agent the terms that the source's InternalOntology defines (B42).
 * @param {RepositoryProgress} progress The record, whose ontology has at least one term.
 * @returns {string} One line.
 */
export function sourceTermsLine(progress) {
  return `The source defines these terms; use their exact names: ${progress.ontology.terms.map(({ name }) => displayField(name)).join(", ")}`;
}

/**
 * What a new session needs to carry on (B22): the commit, the counts of paths, the open batch, offered facts, accepted facts by topic, gaps, topics still unanswered, disagreements, files with text addressed to an agent, and the source's terms. A run that follows an approved export also lists the superseded facts (B35, B61).
 * @param {RepositoryProgress} progress The record.
 * @returns {string} Markdown starting "## Resume", with the sections "Awaiting review", "Accepted", "Topics without an answer", "Gaps" and "Disagreements", each "None." when empty, and "Confirmed by someone who knows the system" and "Superseded" when there is any.
 */
export function formatRepositoryResume(progress) {
  const { read, readable } = runCounts(progress);
  const facts = Object.values(progress.facts).filter((fact) => !fact.superseded).sort(byFactNumber);
  const superseded = Object.values(progress.facts).filter((fact) => fact.superseded).sort(byFactNumber);
  const confirmed = facts.filter(({ confirmation }) => confirmation !== null);
  const replacementsOf = ({ id, superseded: { replacements } }) => [...new Set([...replacements, ...facts.filter(({ replaces }) => replaces?.includes(id)).map((fact) => fact.id)])];
  const topics = ARCHITECTURE_TOPICS.map(({ id }) => id);
  const accepted = topics.map((topic) => [topic, facts.filter((fact) => fact.topic === topic && fact.status === "accepted").map(({ id }) => id)]);
  const batch = [...new Set(progress.batch.map(({ path }) => displayField(path)))];
  const now = [`The run is at ${progress.run.commit}. ${read} of ${readable} readable paths read.`];
  if (batch.length) now.push(`The open batch will be given out again: ${batch.join(", ")}`);
  if (progress.agentText.length) now.push(`Files that hold text addressed to an AI agent: ${progress.agentText.map(displayField).join(", ")}`);
  if (progress.ontology?.terms.length) now.push(sourceTermsLine(progress));
  return ["## Resume", ...now,
    section("Awaiting review", facts.filter(({ status }) => status === "offered").map(offeredLine)),
    section("Accepted", accepted.filter(([, ids]) => ids.length).map(([topic, ids]) => `${topic}: ${ids.join(", ")}`)),
    ...(confirmed.length ? [section("Confirmed by someone who knows the system", [confirmed.map(({ id }) => id).join(", ")])] : []),
    ...(superseded.length ? [section("Superseded", superseded.map((fact) => supersededLine(fact, replacementsOf(fact))))] : []),
    section("Topics without an answer", unansweredTopics(progress)),
    section("Gaps", topics.filter((topic) => progress.gaps[topic]).map((topic) => `${topic}: ${displayField(progress.gaps[topic].examined)}`)),
    section("Disagreements", progress.disagreements.map(({ facts: ids, summary }) => `${ids.join(", ")}: ${displayField(summary)}`)),
  ].join("\n\n") + "\n";
}
