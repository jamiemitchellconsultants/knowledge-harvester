// What a reader is shown of an extract, counted once for the pull request body and for the gate's summary (B21).
import { EVIDENCE_KINDS, bestKind } from "./evidence-kind.mjs";
import { byFactNumber, listPathChanges } from "./extract-changes.mjs";
import { PROGRESS_FILES } from "./extraction-records.mjs";
import { codeSpan } from "./safe-text.mjs";

/** @typedef {import("./extract-page.mjs").FactData} FactData One ExtractedFact. */

/**
 * Counts current facts by EvidenceKind, each under the best kind among its citations.
 * @param {Iterable<FactData>} facts The facts; a superseded one does not count.
 * @returns {{kind: string, facts: number}[]} The kinds that at least one fact counts under, best first.
 */
export function factsByKind(facts) {
  const kinds = [...facts].filter(({ superseded }) => !superseded).map(({ citations }) => bestKind(citations.map(({ evidenceKind }) => evidenceKind)));
  return EVIDENCE_KINDS.map((kind) => ({ kind, facts: kinds.filter((each) => each === kind).length })).filter(({ facts: count }) => count);
}

/**
 * A number of paths in words.
 * @param {number} count The number.
 * @returns {string} Such as "1 path" or "2 paths".
 */
export function pathCount(count) {
  return `${count} ${count === 1 ? "path" : "paths"}`;
}

const MOST_IDS = 20;
const MOST_CAUSES = 5;

/** Fact ids in words, with a count in place of the last of many. */
function idList(ids) {
  const rest = ids.length - MOST_IDS;
  return ids.slice(0, MOST_IDS).join(", ") + (rest > 0 ? ` and ${rest} more` : "");
}

/** The facts that a path's change affects: the published current facts that cite it, and the new ones that do. */
function affectedFacts({ path, from }, { before, after }) {
  const cites = (fact, name) => fact.citations.some((citation) => citation.path === name);
  const published = [...before.facts.values()].filter((fact) => !fact.superseded && cites(fact, from ?? path));
  const added = [...after.facts.values()].filter(({ id }) => !before.facts.has(id)).filter((fact) => cites(fact, path));
  return [...published, ...added].sort(byFactNumber).map(({ id }) => id);
}

/** One entry of the change list in words; its reason and link are quoted. */
function changeLine({ kind, id, change, cause, reason, from, to, replacements }, quote) {
  const name = kind === "gap" ? `gap ${id}` : id;
  const why = cause ? `, ${cause}${replacements.length ? `, replaced by ${idList(replacements)}` : ""}: ${quote(reason)}` : "";
  if (change === "note" && from === to) return `${name} lost a name it was searched by${why}`;
  if (change === "note") return `${name} note on references: ${from} to ${to}${why}`;
  if (change === "evidence-kind") return `${name} evidence kind: ${from} to ${to}`;
  if (change === "confirmed") return to === null ? `${name} no longer confirmed${why}` : `${name} confirmed: ${quote(to)}`;
  if (change === "removed" && kind === "fact") return `${name} removed, because it was superseded and nothing rests on it any more`;
  return `${name} ${change}${why}`;
}

/**
 * Whether a returned item is a claim of the graph, and not a term of the vocabulary.
 * @param {{id: string}} item The entry.
 * @returns {boolean} True for a claim's id.
 */
export const isClaim = ({ id }) => /^c-\d+$/.test(id);

/**
 * A term or claim that waits, and why.
 * @param {import("./evidence-carrier.mjs").ReturnedItem} item The entry.
 * @param {(text: string) => string} quote How to quote its name and the reasons.
 * @returns {string} One line.
 */
function returnedLine({ name, causes }, quote) {
  const why = causes.slice(0, MOST_CAUSES).map(({ cause, fact, replacements, reason }) => `${cause}${fact ? ` on ${fact}` : ""}${replacements.length ? `, replaced by ${idList(replacements)}` : ""}: ${quote(reason)}`);
  const rest = causes.length - MOST_CAUSES;
  return `${quote(name)}: ${why.join("; ")}${rest > 0 ? `; and ${rest} more` : ""}`;
}

/**
 * What a re-export or correction changed (B32, B33, B35, B38, B61 to B65, B69), for the pull request body and the gate's summary alike. Everything that came from a path, a fact or the source is quoted.
 * @param {{before: import("./extract-store.mjs").ExtractData|null, after: import("./extract-store.mjs").ExtractData, returned: import("./evidence-carrier.mjs").ReturnedItem[]}} input The published extract, or null for a first export, the new one, and the terms and claims that wait for review at the head.
 * @param {(text: string) => string} [quote] How to quote a text; defaults to a whole code span.
 * @returns {{title: string, lines: string[]}[]} The lists that are not empty. After a first export only the terms and claims returned can be there.
 */
export function changeGroups({ before, after, returned }, quote = codeSpan) {
  const paths = before ? listPathChanges(before.manifest, after.manifest) : [];
  const suspected = new Set(after.manifest.paths.filter(({ outcome, reason }) => outcome === "excluded" && reason?.startsWith("a secret was suspected (")).map(({ path }) => path));
  const byRule = ({ change }) => change === "entered" || change === "left";
  const pathLine = (entry) => {
    const ids = affectedFacts(entry, { before, after });
    return `${entry.change} ${entry.from === null ? quote(entry.path) : `${quote(entry.from)} to ${quote(entry.path)}`}${ids.length ? `: ${idList(ids)}` : ""}`;
  };
  return [
    { title: "Changed paths", lines: paths.filter((entry) => !byRule(entry)).map(pathLine) },
    { title: "Because a path rule changed", lines: paths.filter((entry) => byRule(entry) && !suspected.has(entry.path)).map(pathLine) },
    { title: "Because a secret is suspected now", lines: paths.filter((entry) => byRule(entry) && suspected.has(entry.path)).map(pathLine) },
    { title: "Changed facts and gaps", lines: before ? after.manifest.changes.map((entry) => changeLine(entry, quote)) : [] },
    { title: "Terms returned for review", lines: returned.filter((item) => !isClaim(item)).map((item) => returnedLine(item, quote)) },
    { title: "Claims returned for review", lines: returned.filter(isClaim).map((item) => returnedLine(item, quote)) },
  ].filter(({ lines }) => lines.length);
}

// The most removed and waiting items to list, and how much of each reason.
const MOST_LISTED = 50, REASON_CHARACTERS = 200;

/** A list that stops with a count, and says where the rest is. */
function cutList(lines, file) {
  const rest = lines.length - MOST_LISTED;
  return [...lines.slice(0, MOST_LISTED), ...(rest > 0 ? [`- and ${rest} more, in ${file}`] : [])].join("\n");
}

/**
 * What the reviewer of a Vocabulary or Graph pull request has to know about what an export returned: the terms or claims that went, and those the team has still to decide (B36).
 * @param {{phase: "Vocabulary"|"Graph", removed: {name: string, reason: string}[], waiting: import("./evidence-carrier.mjs").ReturnedItem[]}} input The phase, what the team let go since the last round, and what still waits.
 * @returns {string[]} A Markdown section for each list that is not empty.
 */
export function returnedSections({ phase, removed, waiting }) {
  const noun = phase === "Graph" ? "Claims" : "Terms", file = PROGRESS_FILES[phase];
  const shortened = (text) => codeSpan(text.length > REASON_CHARACTERS ? `${text.slice(0, REASON_CHARACTERS)}…` : text);
  const why = ({ causes }) => [...new Set(causes.map(({ cause, fact }) => (fact ? `${cause} (${fact})` : cause)))].slice(0, 5).join(", ");
  return [
    ...(removed.length ? [`## ${noun} removed\n\n${cutList(removed.map(({ name, reason }) => `- **${name}**: ${shortened(reason)}`), file)}`] : []),
    ...(waiting.length ? [`## ${noun} that wait for review\n\nThe evidence for these changed, and the team has not decided them yet. They stay as they were approved, and this approval does not cover them.\n\n${cutList(waiting.map((item) => `- **${item.name}**: ${why(item)}`), file)}`] : []),
  ];
}
