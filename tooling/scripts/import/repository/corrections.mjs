// Changing what is already published (B61, B69, ADR 0014): a wrong fact is superseded, and a suspected secret is withheld.
import { scanText } from "../lib/content-scanner.mjs";
import { withheldReason } from "../lib/evidence-carrier.mjs";
import { WITHHELD_NOTICE, WITHHELD_REASON } from "../lib/extract-page.mjs";
import { displayField } from "./batches.mjs";
import { tidyRecord } from "./facts.mjs";
import { quoted, textProblem } from "./wording.mjs";

/** @typedef {import("./progress.mjs").RepositoryProgress} RepositoryProgress The saved export. */
/** @typedef {import("./progress.mjs").WorkingFact} WorkingFact A fact during a run. */
/** @typedef {import("../lib/extract-page.mjs").FactData} FactData One ExtractedFact. */

/**
 * Marks a published fact superseded. It goes back to the citations it was approved with, because only those are supported by a merged manifest.
 * @param {WorkingFact} fact The fact (changed in place).
 * @param {NonNullable<FactData["superseded"]>} superseded Why.
 * @returns {void}
 */
export function supersedeFact(fact, superseded) {
  if (fact.publishedCitations) fact.citations = fact.publishedCitations;
  delete fact.publishedCitations;
  fact.superseded = superseded;
}

const publishedFact = (progress, id) => (typeof id === "string" && Object.hasOwn(progress.facts, id) && progress.facts[id].published ? progress.facts[id] : null);

/** Has a path read again, when the approved export read it and it has not changed. */
function queue(state) {
  if (!state.unchangedParts) return;
  Object.assign(state, { parts: state.unchangedParts, partsRead: [] });
  delete state.unchangedParts;
}

/**
 * Supersedes a published fact at the team's word (B61). The fact keeps its statement and citation. The readable paths it cites, and any in input.paths, are queued for reading, and no others.
 * @param {RepositoryProgress} progress The record of an open run.
 * @param {{fact: string, reason: string, paths?: string[]}} input The fact, why, and other paths a replacement may need.
 * @returns {{refused: string} | {corrected: string, toRead: string[]}} Refused without a one-line reason, for an unknown, unpublished or already superseded fact, or for a path that cannot be read.
 */
export function correctFact(progress, input) {
  const { fact: id, reason, paths = [] } = input ?? {};
  if (typeof reason !== "string" || !reason.trim()) return { refused: "correct needs a reason" };
  const problem = textProblem(reason, 600);
  if (problem) return { refused: `reason: ${problem}` };
  const fact = publishedFact(progress, id);
  if (!fact) return { refused: `${quoted(id)} is not a published fact` };
  if (fact.superseded) return { refused: `${id} is already superseded (${fact.superseded.cause})` };
  if (!Array.isArray(paths)) return { refused: "paths must be a list" };
  for (const path of paths) {
    if (typeof path !== "string" || !Object.hasOwn(progress.paths, path)) return { refused: `${quoted(path)} is not in the selection` };
    const { outcome, reason: why } = progress.paths[path];
    if (outcome !== null) return { refused: `${displayField(path)} cannot be read: ${displayField(why)}` };
  }
  const states = [...new Set([...fact.citations.map(({ path }) => path), ...paths])].map((path) => progress.paths[path]);
  states.forEach(queue);
  supersedeFact(fact, { cause: "corrected", reason: reason.trim(), replacements: [] });
  tidyRecord(progress);
  return { corrected: id, toRead: states.filter(({ parts, partsRead }) => partsRead.length < parts).map(({ path }) => path).sort() };
}

/** Takes a published fact's words away. Its names go too, because nobody says which of its words hold the secret. */
function withholdFact(progress, id) {
  const fact = publishedFact(progress, id);
  if (!fact) return { refused: `${quoted(id)} is not a published fact; reword or drop one that is not published` };
  if (fact.superseded?.cause === "withheld") return { refused: `${id} is already withheld` };
  supersedeFact(fact, { cause: "withheld", reason: "the owner team suspects a secret", replacements: fact.superseded?.replacements ?? [] });
  Object.assign(fact, { statement: WITHHELD_NOTICE, reference: { names: [], found: null } });
  tidyRecord(progress);
  return { withheld: id };
}

/**
 * Replaces a published text with WITHHELD_NOTICE (B69): a fact's statement, which also supersedes the fact as withheld and takes its names away, a gap's examined text or a disagreement's summary.
 * @param {RepositoryProgress} progress The record of an open run.
 * @param {{fact?: string, gap?: string, disagreement?: number}} input Exactly one of a fact's id, a topic or a disagreement's number from 1.
 * @returns {{refused: string} | {withheld: string}} What was withheld.
 */
export function withholdText(progress, input) {
  const given = Object.entries(input ?? {}).filter(([, value]) => value !== undefined && value !== null);
  const [[kind, which] = []] = given;
  if (given.length !== 1 || !["fact", "gap", "disagreement"].includes(kind)) return { refused: "withhold needs one fact, one gap or one disagreement" };
  if (kind === "fact") return withholdFact(progress, which);
  if (kind === "gap") {
    if (typeof which !== "string" || !Object.hasOwn(progress.gaps, which)) return { refused: `${quoted(which)} has no gap` };
    progress.gaps[which].examined = WITHHELD_NOTICE;
    return { withheld: `the gap ${which}` };
  }
  const disagreement = Number.isSafeInteger(which) ? progress.disagreements[which - 1] : undefined;
  if (!disagreement) return { refused: `There is no disagreement ${Number.isSafeInteger(which) ? which : "with that number"}; resume lists them, and the first is 1` };
  disagreement.summary = WITHHELD_NOTICE;
  return { withheld: `disagreement ${which}` };
}

/**
 * Withholds every published text that matches a rule now: statements, gaps, disagreements, reasons, names searched for and links to confirmations. A matching reason becomes WITHHELD_REASON, and matching names and links are removed.
 * @param {RepositoryProgress} progress The record.
 * @returns {{place: string, rule: string}[]} Where and by which rule, never the value.
 */
export function withholdSuspected(progress) {
  const found = [];
  const suspect = (place, text) => {
    const [rule] = typeof text === "string" ? scanText(text) : [];
    if (rule) found.push({ place, rule });
    return rule ?? null;
  };
  for (const fact of Object.values(progress.facts).filter(({ published }) => published)) {
    const { id, reference, superseded } = fact;
    const names = reference.names.filter((name) => !suspect(`${id} names`, name));
    if (names.length < reference.names.length) fact.reference = { names, found: names.length ? reference.found : null };
    if (suspect(`${id} confirmation`, fact.confirmation)) fact.confirmation = null;
    if (superseded && suspect(`${id} reason`, superseded.reason)) superseded.reason = WITHHELD_REASON;
    const rule = suspect(id, fact.statement);
    if (!rule) continue;
    supersedeFact(fact, { cause: "withheld", reason: withheldReason(rule), replacements: superseded?.replacements ?? [] });
    fact.statement = WITHHELD_NOTICE;
  }
  for (const gap of Object.values(progress.gaps)) if (suspect(`gap ${gap.topic}`, gap.examined)) gap.examined = WITHHELD_NOTICE;
  for (const [index, each] of progress.disagreements.entries()) if (suspect(`disagreement ${index + 1}`, each.summary)) each.summary = WITHHELD_NOTICE;
  for (const state of Object.values(progress.paths)) if (suspect(`${displayField(state.path)} reason`, state.unusedReason)) state.unusedReason = WITHHELD_REASON;
  return found;
}
