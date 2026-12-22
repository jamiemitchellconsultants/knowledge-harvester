// Owner-team steering of drafted facts (B19, B20). Each operation runs on a copy of the record, so a refusal leaves it unchanged.
import { displayField } from "./batches.mjs";
import { buildFact, factProblems, nextFactId, noteReferences, recordedAs, tidyRecord } from "./facts.mjs";
import { copiedFrom } from "./source-texts.mjs";
import { quoted, textProblem } from "./wording.mjs";

/** @typedef {import("./progress.mjs").RepositoryProgress} RepositoryProgress The saved export. */
/** @typedef {import("./facts.mjs").FactInput} FactInput A drafted fact. */

/** Thrown inside an operation to refuse it; caught by steerFacts. */
class Refusal extends Error {}
const refuse = (reason) => { throw new Refusal(reason); };

function recorded(work, id) {
  if (typeof id !== "string" || !Object.hasOwn(work.facts, id)) refuse(`${quoted(id)} is not a recorded fact`);
  return work.facts[id];
}

function steerable(work, id) {
  const fact = recorded(work, id);
  if (fact.published) refuse(`${id} is published and cannot be steered; use the correct command`);
  return fact;
}

function distinct(ids, fewest, what) {
  const list = [...new Set(Array.isArray(ids) ? ids : [])];
  if (list.length < fewest) refuse(what);
  return list;
}

function inputOf(fact) {
  return {
    topic: fact.topic, statement: fact.statement, aboutDecision: fact.aboutDecision, names: fact.reference.names,
    citations: fact.citations.map(({ path, lines }) => ({ path, lines })), replaces: fact.replaces,
  };
}

async function record(work, id, input, ctx, label = "") {
  const problems = await factProblems(input, ctx);
  if (problems.length) refuse(label + problems.join("; "));
  const same = recordedAs(work, input.statement);
  if (same && same !== id) refuse(`${label}statement: already recorded as ${same}`);
  const key = id ?? nextFactId(work);
  work.facts[key] = await noteReferences(buildFact(work, key, input, "accepted"), ctx);
  return key;
}

function remove(work, id) {
  delete work.facts[id];
  for (const disagreement of work.disagreements) disagreement.facts = disagreement.facts.filter((each) => each !== id);
  work.disagreements = work.disagreements.filter(({ facts }) => facts.length > 1);
}

async function checkText(text, max, field, ctx) {
  const problem = textProblem(text, max);
  if (problem) refuse(`${field}: ${problem}`);
  const path = await copiedFrom(text, ctx.texts);
  if (path !== null) refuse(`${field}: repeats three or more lines of ${displayField(path)}`);
  return text.trim();
}

const OPERATIONS = {
  async accept(work, op, ctx) {
    const ids = distinct(op.ids, 1, "accept needs the ids of one or more facts");
    for (const id of ids) {
      const fact = steerable(work, id);
      const problems = await factProblems(inputOf(fact), ctx);
      if (problems.length) refuse(`${id}: ${problems.join("; ")}`);
      fact.status = "accepted";
    }
    return ids;
  },

  async reword(work, op, ctx) {
    return [await record(work, op.id, { ...inputOf(steerable(work, op.id)), statement: op.statement }, ctx)];
  },

  async merge(work, op, ctx) {
    const ids = distinct(op.ids, 2, "merge needs the ids of two or more facts");
    const sources = ids.map((id) => inputOf(steerable(work, id)));
    for (const id of ids) remove(work, id);
    return [await record(work, null, {
      topic: op.into?.topic ?? sources[0].topic,
      statement: op.into?.statement,
      names: op.into?.names ?? sources.flatMap(({ names }) => names),
      aboutDecision: sources.every(({ aboutDecision }) => aboutDecision),
      citations: sources.flatMap(({ citations }) => citations),
      replaces: op.into?.replaces ?? sources.flatMap(({ replaces }) => replaces),
    }, ctx)];
  },

  async split(work, op, ctx) {
    const { topic, replaces } = steerable(work, op.id);
    const parts = Array.isArray(op.into) ? op.into : [];
    if (parts.length < 2) refuse("split needs two or more facts");
    remove(work, op.id);
    const ids = [];
    for (const [index, part] of parts.entries()) ids.push(await record(work, null, { topic, replaces, ...part }, ctx, `fact ${index + 1}: `));
    return ids;
  },

  async drop(work, op, ctx) {
    const { citations } = steerable(work, op.id);
    if (typeof op.reason !== "string" || !op.reason.trim()) refuse("drop needs a reason");
    const reason = await checkText(op.reason, 600, "reason", ctx);
    remove(work, op.id);
    const cited = new Set(Object.values(work.facts).filter(({ superseded }) => !superseded).flatMap((fact) => fact.citations.map(({ path }) => path)));
    for (const { path } of citations) if (!cited.has(path)) work.paths[path].unusedReason = reason;
    return [op.id];
  },

  async add(work, op, ctx) {
    return [await record(work, null, op.fact, ctx)];
  },

  async disagree(work, op, ctx) {
    const ids = distinct(op.facts, 2, "disagree needs two or more facts");
    const evidence = ids.map((id) => {
      const fact = recorded(work, id);
      if (fact.superseded) refuse(`${id} is superseded`);
      return JSON.stringify([...new Set(fact.citations.map(({ path }) => path))]);
    });
    if (new Set(evidence).size < 2) refuse("facts that disagree must cite different paths");
    const summary = await checkText(op.summary, 600, "summary", ctx);
    const facts = ids.sort((a, b) => a.slice(1) - b.slice(1));
    work.disagreements = work.disagreements.filter((each) => each.facts.join() !== facts.join());
    work.disagreements.push({ facts, summary });
    return facts;
  },
};

/**
 * Applies one steering operation from the owner team (B19, B20). A refusal changes nothing. Every resulting fact is checked with factProblems again.
 * - {op: "accept", ids}: marks offered facts as accepted;
 * - {op: "reword", id, statement}: new wording, accepted;
 * - {op: "merge", ids, into: {statement, topic?, names?}}: one new accepted fact with every citation, the names of all and the superseded facts they replace unless into gives its own, and the first one's topic; the old ones go;
 * - {op: "split", id, into: FactInput[]}: two or more new accepted facts, whose topic, and the superseded facts they replace, default to the original's; the old one goes;
 * - {op: "drop", id, reason}: the fact goes, and each path that no other current fact cites gets the reason as its unusedReason;
 * - {op: "add", fact: FactInput}: offers and accepts a fact of the team's own;
 * - {op: "disagree", facts, summary}: records that two or more accepted or offered facts disagree, in place of an earlier summary for the same facts. It is refused unless they cite different paths.
 * A published fact cannot be steered: the refusal names the correct command (B61). It can still be part of a disagreement.
 * A dropped, merged or split fact leaves every disagreement it was in; a disagreement left with one fact goes.
 * @param {RepositoryProgress} progress The record (changed in place unless refused).
 * @param {object} op The operation.
 * @param {object} ctx As for factProblems.
 * @returns {Promise<{changed: string[]} | {refused: string}>} Ids created or changed.
 */
export async function steerFacts(progress, op, ctx) {
  const operation = Object.hasOwn(OPERATIONS, op?.op ?? "") ? OPERATIONS[op.op] : null;
  if (!operation) return { refused: `${quoted(op?.op)} is not an operation; use ${Object.keys(OPERATIONS).join(", ")}` };
  const work = structuredClone(progress);
  let changed;
  try {
    changed = await operation(work, op, { ...ctx, progress: work });
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
  tidyRecord(work);
  Object.assign(progress, work);
  return { changed };
}
