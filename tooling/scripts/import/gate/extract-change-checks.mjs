// The gate's comparison of a repository export with the one it follows (B33, B35, B65, ADR 0014). It trusts neither the
// pull request body nor the change list: it works both out again from the pages, the manifests and the records.
import { canonicalJson } from "../lib/canonical-json.mjs";
import { scanText } from "../lib/content-scanner.mjs";
import { carryEvidence, carrySourceTerms } from "../lib/evidence-carrier.mjs";
import { byFactNumber, factsInUse, listChanges, namesLost } from "../lib/extract-changes.mjs";
import { WITHHELD_NOTICE, WITHHELD_REASON } from "../lib/extract-page.mjs";
import { PROGRESS_FILES, emptyProgress, recordedName } from "../lib/extraction-records.mjs";
import { displayField } from "../lib/safe-text.mjs";

/** @typedef {import("../lib/extract-store.mjs").ExtractData} ExtractData Everything in content/_repository/ at one revision. */
/** @typedef {import("../lib/extract-page.mjs").FactData} FactData One ExtractedFact. */

const same = (a, b) => canonicalJson(a) === canonicalJson(b);
const short = (commit) => (commit ? commit.slice(0, 7) : "none");

const HAPPENED = { note: "'s note on references changed", "evidence-kind": "'s evidence kind changed" };
const happened = ({ kind, id, change }) => (kind === "gap" ? `The gap ${displayField(id)} was ${change}` : `${displayField(id)}${HAPPENED[change] ?? ` was ${change}`}`);

/** How the change list differs from what really changed. */
function listProblems(written, expected) {
  if (same(written, expected)) return [];
  const about = ({ kind, id, change }) => JSON.stringify([kind, id, change]);
  const [inList, real] = [written, expected].map((entries) => Map.groupBy(entries, about));
  const missing = expected.filter((entry) => !inList.has(about(entry))).map((entry) => `${happened(entry)}, but the change list has no such entry.`);
  const invented = written.filter((entry) => !real.has(about(entry))).map((entry) => `The change list says that ${happened(entry).replace(/^The/, "the")}, but it was not.`);
  const other = expected.filter((entry) => inList.has(about(entry)) && !same(inList.get(about(entry)), real.get(about(entry)))).map((entry) => `${happened(entry)}, but the change list describes it in another way.`);
  const problems = [...missing, ...invented, ...other];
  return problems.length ? problems : ["The change list is not in the order that the export writes."];
}

/** What both manifests say about the paths that a published fact cites. */
function comparePaths(before, after) {
  const renamed = new Map(after.manifest.paths.filter(({ renamedFrom }) => renamedFrom !== null).map(({ path, renamedFrom }) => [renamedFrom, path]));
  const entries = ({ manifest }) => new Map(manifest.paths.map((entry) => [entry.path, entry]));
  const old = entries(before), current = entries(after);
  const nameNow = (path) => renamed.get(path) ?? path;
  return {
    nameNow,
    sameContent: (path) => (old.get(path)?.contentId ?? null) !== null && old.get(path).contentId === current.get(nameNow(path))?.contentId,
    inExtract: (path) => ["exported", "unused"].includes(current.get(nameNow(path))?.outcome),
  };
}

const pathsOf = ({ citations }) => [...new Set(citations.map(({ path }) => path))];
const listed = (paths) => paths.map(displayField).join(", ");

/** Whether the cause of a fact that was superseded now is borne out by the manifests. */
function causeProblems({ id, superseded: { cause, reason }, citations }, paths) {
  const cited = pathsOf({ citations });
  if (cause === "lines-changed" && cited.every(paths.sameContent)) return [`${id} is superseded for changed lines, but the content of ${listed(cited)} is the same.`];
  if (cause === "path-left" && cited.every(paths.inExtract)) return [`${id} is superseded because a path left, but ${listed(cited)} is still in the extract.`];
  if (["corrected", "withheld"].includes(cause) && !reason.trim()) return [`${id} was ${cause} without a reason.`];
  return [];
}

/** What is said about a superseded fact may only grow: it can be withheld, and gain replacements. */
function supersededProblems(before, after, { paths, facts }) {
  const { id, superseded } = after, earlier = before.superseded;
  const problems = [];
  if (!earlier || superseded.cause !== earlier.cause) {
    if (earlier && superseded.cause !== "withheld") problems.push(`${id} was superseded for ${earlier.cause}, and the cause is ${superseded.cause} now.`);
    else problems.push(...causeProblems(after, paths));
  } else if (superseded.reason !== earlier.reason && !(superseded.reason === WITHHELD_REASON && scanText(earlier.reason).length)) {
    problems.push(`The reason why ${id} was superseded changed.`);
  }
  if (!same(before.citations, after.citations)) problems.push(`${id} is superseded, so it must keep the citations it was published with.`);
  if (!(earlier?.replacements ?? []).every((each) => superseded.replacements.includes(each))) problems.push(`${id} lost a fact that replaces it.`);
  const unknown = superseded.replacements.filter((each) => !earlier?.replacements.includes(each) && !facts.has(each));
  if (unknown.length) problems.push(`${id} is replaced by ${unknown.join(", ")}, which is not there.`);
  return problems;
}

/** Whether the citations of a staying fact are the published ones, moved. */
function citationProblems(before, after, { nameNow, sameContent }) {
  const problems = [];
  const groups = Map.groupBy(after.citations, ({ path }) => path), expected = new Map(pathsOf(before).map((path) => [nameNow(path), path]));
  for (const path of groups.keys()) if (!expected.has(path)) problems.push(`${before.id} cites ${displayField(path)}, which it did not cite before.`);
  const ordered = (citations) => citations.map(({ lines }) => lines).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const lengths = (citations) => citations.map(({ lines: [first, last] }) => last - first).sort((a, b) => a - b);
  for (const [path, old] of expected) {
    const was = before.citations.filter((citation) => citation.path === old), is = groups.get(path) ?? [];
    if (sameContent(old) && !same(ordered(was), ordered(is))) problems.push(`${before.id} cites other lines of ${displayField(path)}, although its content is the same.`);
    else if (!same(lengths(was), lengths(is))) problems.push(`${before.id} does not cite as many lines of ${displayField(path)} as before.`);
  }
  return problems;
}

/** A confirmation is recorded once (B62). It only goes when its link is suspected of holding a secret. */
function confirmationProblems(before, { id, confirmation }) {
  if (confirmation === before.confirmation) return [];
  if (before.confirmation === null) return before.superseded ? [`${id} was superseded, so it cannot be confirmed now.`] : [];
  return confirmation === null && scanText(before.confirmation).length ? [] : [`${id}'s confirmation changed. A recorded confirmation stays as it is.`];
}

/** What is wrong with a published fact in the new extract. */
function factProblems(before, after, context) {
  const { id, statement, superseded } = after;
  const withheld = superseded?.cause === "withheld";
  const problems = [];
  if (statement !== before.statement && !(withheld && statement === WITHHELD_NOTICE)) problems.push(`${id}'s statement changed. A published fact is never reworded: the new wording is a new fact.`);
  if (withheld && statement !== WITHHELD_NOTICE) problems.push(`${id} is withheld, but its statement is still there.`);
  const { pageOf } = context;
  if (pageOf.after.get(id) !== pageOf.before.get(id)) problems.push(`${id} moved from ${displayField(String(pageOf.before.get(id)))} to ${displayField(String(pageOf.after.get(id)))}.`);
  if (after.topic !== before.topic) problems.push(`${id} changed its topic.`);
  const gained = after.reference.names.some((name) => !before.reference.names.includes(name));
  if (gained || (!withheld && namesLost(before, after).some((name) => !scanText(name).length))) problems.push(`${id} was published with other names than it has now.`);
  problems.push(...confirmationProblems(before, after));
  if (before.superseded && !superseded) problems.push(`${id} was superseded and is not any more.`);
  else if (superseded) problems.push(...supersededProblems(before, after, context));
  else problems.push(...citationProblems(before, after, context.paths));
  return problems;
}

/**
 * Compares the published extract with the head's, without trusting the pull request body (B33, ADR 0014). Problems, in this order:
 * - source.previousCommit is not the published commit;
 * - the change list differs from listChanges: a change with no entry, or an entry with no such change;
 * - for each published fact: its statement changed under its id, unless it became WITHHELD_NOTICE with the cause withheld; it moved to another page, changed topic, or is no longer superseded; its names changed, other than by taking away one that is suspected of holding a secret; its new cause is not borne out by the manifests, or has no reason; what was said about a superseded fact changed, other than by withholding it or adding a replacement; or the citations of a staying fact do not match the published ones one for one, by path or renamedFrom, or name other lines although the content is the same;
 * - a confirmation changed, went without its link being suspected of holding a secret, or was given to a fact that was already superseded;
 * - a fact removed that was not superseded before, or that an accepted term or claim still rests on;
 * - a new fact's number is below the published nextFact, or nextFact went down.
 * @param {{before: ExtractData|null, after: ExtractData, progresses: (object|null)[]}} input The published extract, or null for a first export; the new one; and the Vocabulary and Graph records, at the head and on the base branch. A first export needs no previousCommit and lists everything as added.
 * @returns {string[]} Problems.
 */
export function checkExtractChanges({ before, after, progresses }) {
  const { source, changes, nextFact } = after.manifest;
  const published = before?.manifest.source.commit ?? null;
  const problems = [];
  if (source.previousCommit !== published) problems.push(`The manifest says that it follows the export at ${short(source.previousCommit)}, but the approved one is ${published ? `at ${short(published)}` : "still to come"}.`);
  problems.push(...listProblems(changes, listChanges(before, after)));
  if (!before) return problems;

  const context = { paths: comparePaths(before, after), facts: after.facts, pageOf: { before: before.pageOf, after: after.pageOf } };
  const facts = [...before.facts.values()].sort(byFactNumber);
  for (const fact of facts) if (after.facts.has(fact.id)) problems.push(...factProblems(fact, after.facts.get(fact.id), context));
  const used = progresses.map(factsInUse);
  for (const { id, superseded } of facts.filter((fact) => !after.facts.has(fact.id))) {
    if (!superseded) problems.push(`${id} was removed, but it was not superseded in the approved export.`);
    const names = [...new Set(used.flatMap((uses) => uses.get(id) ?? []))];
    if (names.length) problems.push(`${id} was removed, but ${names.map(displayField).join(", ")} still ${names.length === 1 ? "rests" : "rest"} on it.`);
  }
  const first = before.manifest.nextFact;
  for (const { id } of [...after.facts.values()].sort(byFactNumber)) if (!before.facts.has(id) && id.slice(1) < first) problems.push(`${id} is a new fact with a number below ${first}, the next one that was free.`);
  if (nextFact < first) problems.push(`nextFact went down from ${first} to ${nextFact}.`);
  return problems;
}

const DECISION_FILES = /^import\/decisions\//;

/** An item without what an export may change: where its facts are on their pages. */
function settled(item) {
  const place = ({ path, lines, startLine, endLine, ...citation }) => (citation.fact ? citation : { path, lines, startLine, endLine, ...citation });
  const all = (citations = []) => citations.map(place);
  return { ...item, supportingPages: all(item.supportingPages), citations: all(item.citations), conditions: (item.conditions ?? []).map((condition) => ({ ...condition, citations: all(condition.citations) })) };
}
const settledAll = (items = {}) => Object.fromEntries(Object.entries(items).map(([id, item]) => [id, settled(item)]));

/** What an export changed in a record's accepted items besides where facts are. */
function acceptedProblems(base, head, { file, noun }) {
  const was = settledAll(base.accepted), is = settledAll(head.accepted), shown = (item) => displayField(String(recordedName(item)));
  const problems = Object.entries(was).flatMap(([id, item]) => {
    if (!Object.hasOwn(is, id)) return [`${shown(item)} was removed from ${file}, but an Export pull request decides no ${noun}.`];
    return same(item, is[id]) ? [] : [`${shown(item)} was changed in ${file}, but an Export pull request decides no ${noun}.`];
  });
  for (const id of Object.keys(is)) if (!Object.hasOwn(was, id)) problems.push(`${shown(is[id])} was accepted in ${file}, but an Export pull request decides no ${noun}.`);
  return problems;
}

/** What an export changed in the rest of a record besides where facts are and what waits for review. */
function otherProblems(base, head, { file, noun }) {
  const rest = ({ accepted, returnedForReview, pendingProposals, ...others }) => ({ ...others, pendingProposals: settledAll(pendingProposals) });
  const before = rest(base), after = rest(head);
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => !same(before[key] ?? null, after[key] ?? null))
    .map((key) => `${displayField(key)} was changed in ${file}, but an Export pull request only returns ${noun}s there.`);
}

/** The terms or claims that the extract returns and the head does not, or the other way round. */
function returnProblems(expected, actual) {
  const problems = [];
  for (const { id, name, causes } of Object.values(expected)) {
    const written = actual[id]?.causes ?? [], shown = displayField(name);
    const facts = causes.filter(({ fact }) => fact !== null), source = causes.find(({ sourceTerm }) => sourceTerm);
    const missing = facts.filter(({ fact }) => !written.some((cause) => cause.fact === fact));
    problems.push(...missing.map(({ fact, reason }) => `${shown} rests on ${fact}, which is ${reason.endsWith("is no longer published.") ? "no longer published" : "superseded"}, but it is not returned for review.`));
    const inSource = written.find(({ sourceTerm }) => sourceTerm);
    if (source && !inSource) problems.push(`${shown} is affected by a change in the source's ontology, but it is not returned for review.`);
    if (missing.length || (source && !inSource)) continue;
    // Only the export can read the source's descriptions, so those are left to the reviewers.
    const comparable = (entries) => entries.map(({ sourceTerm, ...cause }) => ({ ...cause, sourceTerm: sourceTerm && { name: sourceTerm.name, change: sourceTerm.change } }));
    if (actual[id].id !== id || actual[id].name !== name || !same(comparable(causes), comparable(written))) problems.push(`The entry that returns ${shown} for review does not agree with the extract.`);
  }
  for (const [id, entry] of Object.entries(actual)) if (!Object.hasOwn(expected, id)) problems.push(`${displayField(String(entry?.name ?? id))} is returned for review, but nothing that it rests on changed.`);
  return problems;
}

/** The items whose evidence does not lead to their facts' lines in the new extract. */
function astrayProblems(head, after, { file }) {
  return [...Object.values(head.accepted), ...Object.values(head.pendingProposals ?? {})].flatMap((item) => {
    const lined = [...(item.citations ?? []), ...(item.conditions ?? []).flatMap(({ citations = [] }) => citations)].map(({ startLine, endLine, ...citation }) => ({ ...citation, lines: [startLine, endLine] }));
    return [...(item.supportingPages ?? []), ...lined]
      .filter(({ fact, path, lines }) => after.lineRanges.has(fact) && (path !== after.pageOf.get(fact) || !same(lines, after.lineRanges.get(fact))))
      .map(({ fact }) => `The evidence of ${displayField(String(recordedName(item)))} in ${file} does not lead to ${fact}.`);
  });
}

/** What an export did to the Graph record that it may not. Where checkClaimsUnchanged compared the accepted claims themselves, they are read here only in a record that was not there before, so that no change is named twice. Where it did not run, as for a division export or a group with no published claims file, they are compared here. */
function claimsCarried({ base: published, head: written, after, claimsCompared }) {
  if (!published && !written) return [];
  const about = { file: PROGRESS_FILES.Graph, noun: "claim" };
  if (!written) return [`${about.file} was removed, but an Export pull request decides no claim.`];
  const base = published ?? emptyProgress("Graph"), expected = structuredClone(base);
  carryEvidence({ progress: expected, extract: after });
  return [...(published && claimsCompared ? [] : acceptedProblems(base, written, about)), ...otherProblems(base, written, about), ...returnProblems(expected.returnedForReview ?? {}, written.returnedForReview ?? {}), ...astrayProblems(written, after, about)];
}

/**
 * Checks that an Export pull request makes no review decision (B33, B35, B65):
 * - the files of the vocabulary and the files in import/decisions/ are unchanged;
 * - each accepted term at the base is at the head with the same fields, apart from where its facts are on their pages, and nothing else in either record changed;
 * - an accepted term or claim that rests on a superseded fact has an entry in returnedForReview with that fact;
 * - every term that carrySourceTerms would return, from the two manifests and the base's vocabulary, has an entry;
 * - no other term or claim has one, and the evidence of each leads to its facts' lines in the new extract.
 * It also applies to a first export, with no earlier ontology. The accepted claims are compared like the accepted terms, unless claimsCompared says that checkClaimsUnchanged has compared them.
 * @param {{changedFiles: string[], baseRecord: object|null, headRecord: object|null, baseGraphRecord?: object|null, headGraphRecord?: object|null, after: ExtractData, previousOntology: object|null, declared: string[], reused: {name: string}[], vocabularyFiles?: string[], claimsCompared?: boolean}} input What the two commits hold: the Vocabulary records, the Graph records (default none), and the new extract; vocabularyFiles names the Turtle and the Markdown (default docs/ontology.ttl and docs/ontology.md); claimsCompared is true only when checkClaimsUnchanged ran on the same two Graph records (default false).
 * @returns {string[]} Problems.
 */
export function checkTermsCarried({ changedFiles, baseRecord, headRecord, baseGraphRecord = null, headGraphRecord = null, after, previousOntology, declared, reused, vocabularyFiles = ["docs/ontology.ttl", "docs/ontology.md"], claimsCompared = false }) {
  const about = { file: PROGRESS_FILES.Vocabulary, noun: "term" };
  const problems = [
    ...changedFiles.filter((path) => vocabularyFiles.includes(path) || DECISION_FILES.test(path)).map((path) => `A reviewed file changed: an Export pull request cannot change ${displayField(path)}.`),
    ...claimsCarried({ base: baseGraphRecord, head: headGraphRecord, after, claimsCompared }),
  ];
  const base = baseRecord ?? emptyProgress("Vocabulary"), head = headRecord ?? emptyProgress("Vocabulary");
  if (baseRecord && !headRecord) return [...problems, `${about.file} was removed, but an Export pull request decides no term.`];
  const expected = structuredClone(base);
  carryEvidence({ progress: expected, extract: after });
  carrySourceTerms({ progress: expected, declared, reused, ontology: after.manifest.ontology, previous: previousOntology, descriptions: null });
  return [...problems, ...acceptedProblems(base, head, about), ...otherProblems(base, head, about), ...returnProblems(expected.returnedForReview ?? {}, head.returnedForReview ?? {}), ...astrayProblems(head, after, about)];
}
