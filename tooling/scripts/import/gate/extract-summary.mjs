import { ARCHITECTURE_TOPICS } from "../lib/architecture-topics.mjs";
import { changeGroups, factsByKind, pathCount } from "../lib/extract-report.mjs";
import { PATH_OUTCOMES } from "../lib/repository-manifest.mjs";
import { codeSpan, markdownText } from "../lib/safe-text.mjs";

/** @typedef {import("../lib/extract-store.mjs").ExtractData} ExtractData Everything in content/_repository/ at one revision. */

const list = (items) => (items.length ? items.map((item) => `- ${item}`).join("\n") : "None.");
const table = (heading, rows) => [heading, "| --- | --- |", ...rows.map(([name, count]) => `| ${name} | ${count} |`)].join("\n");

/**
 * What a re-export or correction changed (B32, B38, B61 to B65, B69): paths added, changed, renamed and removed, each with the facts that cite it; those a rule change brought in or took out, listed apart; then corrections, confirmations, updated notes and kinds, withheld texts, gaps and returned terms.
 * @param {{before: ExtractData|null, after: ExtractData, returned: import("../lib/evidence-carrier.mjs").ReturnedItem[]}} input Both extracts, before being null for a first export, and the terms returned at the head.
 * @returns {string} Markdown starting "### Changes since the approved export"; "" for a first export that returns no term.
 */
export function renderExtractChanges({ before, after, returned }) {
  const groups = changeGroups({ before, after, returned });
  if (!before && !groups.length) return "";
  return ["### Changes since the approved export", ...(groups.length ? groups.map(({ title, lines }) => `**${title}**\n\n${list(lines)}`) : ["None."])].join("\n\n");
}

/**
 * The job summary for a repository export (B21, B53): the pinned commit; totals by ManifestOutcome; facts by EvidenceKind, each under its best kind, and the kinds not found; confirmed and unconfirmed counts; disagreements; gaps; unmatched paths by area; and every path that is not exported with its reason.
 * @param {{extract: ExtractData, investigationReference: string}} input The extract and the reference (B58).
 * @returns {string} Markdown starting "### Repository export".
 */
export function renderExtractSummary({ extract, investigationReference }) {
  const { source, totals, evidenceNotFound, disagreements, unmatched, paths } = extract.manifest;
  const current = [...extract.facts.values()].filter(({ superseded }) => !superseded);
  const confirmed = current.filter(({ confirmation }) => confirmation !== null).length;
  const gaps = ARCHITECTURE_TOPICS.flatMap(({ id }) => extract.gaps.get(id) ?? []);
  return [
    "### Repository export",
    `Source: ${codeSpan(source.url)}`,
    `Commit: \`${source.commit}\``,
    `Investigation: ${investigationReference.startsWith("https://") ? investigationReference : markdownText(investigationReference)}`,
    table("| Outcome | Paths |", [...PATH_OUTCOMES.map((outcome) => [outcome, totals[outcome]]), ["all matched paths", totals.matched]]),
    table("| Kind of evidence | Facts |", factsByKind(current).map(({ kind, facts }) => [kind, facts])),
    `Kinds not found: ${evidenceNotFound.join(", ") || "none"}`,
    `Confirmed: ${confirmed}. Not confirmed: ${current.length - confirmed}.`,
    "#### Disagreements",
    list(disagreements.map(({ facts, summary }) => `${facts.join(", ")}: ${markdownText(summary)}`)),
    "#### Gaps",
    list(gaps.map(({ topic, examined }) => `${topic}: ${markdownText(examined)}`)),
    "#### Not examined: paths that no rule matched",
    list(unmatched.map(({ area, paths: count }) => `${markdownText(area)}: ${pathCount(count)}`)),
    "#### Paths not exported",
    list(paths.filter(({ outcome }) => outcome !== "exported").map(({ path, outcome, reason }) => `${codeSpan(path)}: ${outcome}, ${markdownText(reason ?? "no reason")}`)),
  ].join("\n\n");
}
