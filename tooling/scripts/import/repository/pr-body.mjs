import { phaseMarker, phaseStatus } from "../gate/tracking.mjs";
import { changeGroups, factsByKind, pathCount } from "../lib/extract-report.mjs";
import { fingerprintLine } from "../lib/fingerprint.mjs";
import { APPROVAL_SCOPE_HEADING, REPOSITORY_EXPORT_APPROVAL_SCOPE } from "../lib/handoff-wording.mjs";
import { EXTRACT_FOLDER, PATH_OUTCOMES } from "../lib/repository-manifest.mjs";
import { codeSpan } from "../lib/safe-text.mjs";
import { commitGoneNote } from "./re-export.mjs";
import { isSuspectedSecret } from "./selection.mjs";

/** @typedef {import("../lib/extract-page.mjs").FactData} FactData One ExtractedFact. */
/** @typedef {import("../lib/extract-page.mjs").GapData} GapData One KnowledgeGap. */
/** @typedef {import("../lib/repository-manifest.mjs").RepositoryManifest} RepositoryManifest The published accounting. */

// GitHub refuses a body of more than 65,536 characters.
const MOST_CHARACTERS = 60000;
// How much of the lists to show: everything that fits, and less of each entry before fewer entries.
const SIZES = [{ paths: 100, others: Infinity, characters: Infinity }, { paths: 100, others: 100, characters: 200 }, { paths: 50, others: 50, characters: 100 }, { paths: 20, others: 20, characters: 80 }];

function list(items, most = Infinity) {
  if (!items.length) return "None.";
  const rest = items.length - most;
  return [...items.slice(0, most), ...(rest > 0 ? [`and ${rest} more, in ${EXTRACT_FOLDER}/manifest.json`] : [])].map((item) => `- ${item}`).join("\n");
}

/**
 * The paths that were not exported, in the order a reviewer needs them: suspected secrets, then failed, excluded, unsupported and unused paths (B21, B28). Suspected secrets and failed paths are cut only when GitHub would refuse the body; each other group has its own limit, so that many unused paths cannot push an excluded or unsupported one out of sight.
 * @param {RepositoryManifest["paths"]} paths Every matched path.
 * @param {(text: string) => string} quote Puts a text in a code span, shortened to the size's length.
 * @param {{paths: number, others: number}} size How many entries to show of each group.
 * @returns {string} Markdown, with a heading for each group that has a path, or "None.".
 */
function notExported(paths, quote, size) {
  const secrets = paths.filter(isSuspectedSecret);
  const groups = [
    { title: "Suspected secrets", intro: "These files were left out because the scanner suspected a secret in them. Only the rule that matched is shown, never the value. Ask the source's owners to check each one.", entries: secrets, most: size.others },
    { title: "Failed", intro: "These could not be read.", entries: paths.filter(({ outcome }) => outcome === "failed"), most: size.others },
    { title: "Excluded", intro: "A path rule left these out.", entries: paths.filter((entry) => entry.outcome === "excluded" && !secrets.includes(entry)), most: size.paths },
    { title: "Unsupported", intro: "These could not be read as text.", entries: paths.filter(({ outcome }) => outcome === "unsupported"), most: size.paths },
    { title: "Unused", intro: "These were read, but no fact cites them.", entries: paths.filter(({ outcome }) => outcome === "unused"), most: size.paths },
  ].filter(({ entries }) => entries.length);
  if (!groups.length) return "None.";
  return groups.map(({ title, intro, entries, most }) => `### ${title} (${entries.length})\n\n${intro}\n\n${list(entries.map(({ path, outcome, reason }) => quote(`${path}: ${outcome}, ${reason}`)), most)}`).join("\n\n");
}

function renderBody({ manifest, facts, gaps, investigationReference, closes, fingerprint, before = null, returned = [], graphCarried = false, earlierCommitGone = false }, size) {
  const { source, totals, paths, unmatched, evidenceNotFound, disagreements } = manifest;
  // Names and free text go in code spans: GitHub would otherwise act on a mention or a closing keyword in them.
  const quote = (text) => codeSpan(text.length > size.characters ? `${text.slice(0, size.characters)}…` : text);
  const investigation = /^https:\/\/[^\s<>]+$/.test(investigationReference) ? `<${investigationReference}>` : codeSpan(investigationReference);
  const missing = evidenceNotFound.length ? `\n\nKinds not found: ${evidenceNotFound.join(", ")}. That is not a failure.` : "";
  const after = { manifest, facts: new Map(facts.map((fact) => [fact.id, fact])), gaps: new Map(gaps.map((gap) => [gap.topic, gap])) };
  const changes = changeGroups({ before, after, returned }, quote).map(({ title, lines }) => `### ${title}\n\n${list(lines, size.others)}`);
  const secrets = paths.filter(isSuspectedSecret).length;
  const sections = [
    phaseMarker("Export") + (closes === null ? "" : `\nCloses #${closes}`),
    "## Repository export under review",
    list([`Source: ${codeSpan(source.url)}`, `Revision: ${codeSpan(source.revision)}`, `Commit: \`${source.commit}\``, ...(source.previousCommit ? [`Commit of the export it follows: \`${source.previousCommit}\``] : []), `Investigation: ${investigation}`]),
    ...(earlierCommitGone ? [commitGoneNote(source.previousCommit)] : []),
    ...(changes.length ? ["## Changes since the approved export", ...changes] : []),
    "## Totals",
    ["| Outcome | Paths |", "| --- | --- |", ...PATH_OUTCOMES.map((outcome) => `| ${outcome} | ${totals[outcome]} |`), `| all matched paths | ${totals.matched} |`].join("\n")
      + (secrets ? `\n\nOf the excluded paths, ${pathCount(secrets)} ${secrets === 1 ? "was" : "were"} left out because a secret was suspected. They are listed first under Paths not exported.` : ""),
    "## Facts by kind of evidence",
    list(factsByKind(facts).map(({ kind, facts: count }) => `${kind}: ${count}`)) + missing,
    "## Disagreements",
    list(disagreements.map(({ facts: ids, summary }) => `${ids.join(", ")}: ${quote(summary)}`), size.others),
    "## Gaps",
    `No answer was found for these topics. That is not proof that the system lacks one.\n\n${list(gaps.map(({ topic, examined }) => `${topic}: ${quote(examined)}`))}`,
    "## Not examined",
    totals.unmatched === 0 ? "A path rule matched every path at the commit."
      : `No path rule matched ${pathCount(totals.unmatched)} at the commit, by top-level area:\n\n${list(unmatched.map(({ area, paths: count }) => quote(`${area}: ${pathCount(count)}`)), size.others)}`,
    "## Paths not exported",
    notExported(paths, quote, size),
    ...(graphCarried ? ["## Published graph", "The evidence and refresh records of the published graph, and the view rendered from it, were updated to match these pages. No claim changed."] : []),
    `${APPROVAL_SCOPE_HEADING}\n\n${REPOSITORY_EXPORT_APPROVAL_SCOPE}`,
    "## Sampling record (optional)",
    "Commit sampled:\nFacts sampled (ids):\nDiscrepancies found:\nConclusion or next action:",
    fingerprintLine(fingerprint),
  ];
  return `${sections.join("\n\n")}\n`;
}

/**
 * The pull request body (B21, B58): the Export phase marker; "Closes #<n>" when closes is given; the source, revision and commit; the investigationReference; a note when the approved commit is gone (B40); for a re-export or correction, the paths, facts and gaps it changed, and for any export the terms it returns for review (B32, B35, B65); totals; facts by EvidenceKind; disagreements; gaps; what was not examined; every path that is not exported with its reason, grouped as suspected secrets, failed, excluded, unsupported and unused in that order, at most 100 of each of the last three with a count of the rest; a note when the published graph's records were updated (B66); the approval scope; and the AI-Fingerprint footer. Long entries are shortened when GitHub would refuse the body; the manifest and the pages hold them whole.
 * @param {{manifest: RepositoryManifest, facts: FactData[], gaps: GapData[], investigationReference: string, closes: number|null, fingerprint: string, before?: import("../lib/extract-store.mjs").ExtractData|null, returned?: import("../lib/evidence-carrier.mjs").ReturnedItem[], graphCarried?: boolean, earlierCommitGone?: boolean}} input What to show; before is the published extract (default none), returned the terms that wait for review (default none), and graphCarried whether graph records were updated (default false), and earlierCommitGone whether the commit of the export it follows could no longer be read (default false).
 * @returns {string} Markdown.
 */
export function renderRepositoryPrBody(input) {
  const bodies = SIZES.map((size) => renderBody(input, size));
  return bodies.find((body) => body.length <= MOST_CHARACTERS) ?? bodies.at(-1);
}

/**
 * Which sub-issue an Export pull request closes (B6): the open Export sub-issue, when the repository is the only source or the Confluence export is already on the default branch; otherwise none.
 * @param {{exportSource: string, exportIssue: {number: number, state: string}|null, confluenceExported: boolean}} input The group's source, the sub-issue and whether content/manifest.json is on the default branch.
 * @returns {number|null} The issue number.
 */
export function issueToClose({ exportSource, exportIssue, confluenceExported }) {
  const completes = exportSource === "repository" || confluenceExported;
  return completes && phaseStatus(exportIssue) === "open" ? exportIssue.number : null;
}
