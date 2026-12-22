// Phase tracking in a group repository (C9): the tracking issue and one labelled sub-issue per ImportPhase,
// each carrying a marker so the gate can find it without relying on titles.
import { PHASES } from "../lib/tooling-manifest.mjs";

/** The label on every phase sub-issue. */
export const PHASE_LABEL = "import-phase";
/** The marker in the tracking issue body. */
export const TRACKING_MARKER = "<!-- import-tracking -->";

/**
 * The marker naming a phase in a sub-issue or pull request body.
 * @param {string} phase An ImportPhase value.
 * @returns {string} "<!-- import-phase: <phase> -->".
 */
export function phaseMarker(phase) {
  return `<!-- import-phase: ${phase} -->`;
}

/**
 * The phase a body's marker names.
 * @param {string|null|undefined} body Issue or pull request body.
 * @returns {"Export"|"Vocabulary"|"Graph"|"Join"|null} The phase, or null.
 */
export function markedPhase(body) {
  const match = /<!-- import-phase: (\w+) -->/.exec(body ?? "");
  return match && PHASES.includes(match[1]) ? match[1] : null;
}

/**
 * @typedef {{number: number, state: "open"|"closed", stateReason: string|null}} PhaseIssue
 */

/**
 * Loads the phase sub-issues by label and marker.
 * @param {import("../lib/gh.mjs").Gh} gh The wrapper.
 * @returns {Promise<Partial<Record<"Export"|"Vocabulary"|"Graph"|"Join", PhaseIssue>>>} One entry per phase found; pull requests in the listing are ignored.
 */
export async function loadPhaseIssues(gh) {
  const listing = (await gh.api(gh.repoPath(`/issues?labels=${PHASE_LABEL}&state=all&per_page=100`), { paginate: true })) ?? [];
  const found = {};
  for (const issue of [...listing].sort((a, b) => a.number - b.number)) {
    if (issue.pull_request) continue;
    const phase = markedPhase(issue.body);
    if (!phase || found[phase]) continue;
    found[phase] = { number: issue.number, state: issue.state, stateReason: issue.state_reason ?? null };
  }
  return found;
}

/**
 * A phase's completion status.
 * @param {PhaseIssue|undefined} issue Its sub-issue.
 * @returns {"missing"|"open"|"done"|"not-planned"} done for closed as completed (or any reason other than not_planned).
 */
export function phaseStatus(issue) {
  if (!issue) return "missing";
  if (issue.state !== "closed") return "open";
  return issue.stateReason === "not_planned" ? "not-planned" : "done";
}
