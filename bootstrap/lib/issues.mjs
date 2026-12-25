// Tracking issues for a group repository (C1, B83): one tracking issue and one labelled sub-issue per
// ImportPhase. Issues are found again by their markers, so the command can be re-run safely.
import { PHASES, isDelivered } from "../../tooling/scripts/import/lib/tooling-manifest.mjs";
import { PHASE_LABEL, TRACKING_MARKER, markedPhase, phaseMarker } from "../../tooling/scripts/import/gate/tracking.mjs";

/** The heading an ExpertConsultation comment starts with (B45, U1). */
export const EXPERT_CONSULTATION_HEADING = "### Expert consultation";

/**
 * The body of a phase sub-issue.
 * @param {string} phase An ImportPhase value.
 * @param {boolean} delivered Whether the scope delivers it.
 * @returns {string} The phase marker, "Phase pull requests close this issue.", how to record an ExpertConsultation (B45), and, when deferred, "Deferred in this repository's delivery scope (import/tooling.json); an upgrade makes it available."
 */
export function phaseIssueBody(phase, delivered) {
  const lines = [
    phaseMarker(phase),
    "Phase pull requests close this issue.",
    `Before approving this phase's pull request, record any domain experts you consulted as a comment on this issue starting with "${EXPERT_CONSULTATION_HEADING}", naming who you consulted and their comments. The import gate does not check it.`,
  ];
  if (!delivered) lines.push("Deferred in this repository's delivery scope (import/tooling.json); an upgrade makes it available.");
  return lines.join("\n");
}

/**
 * Finds the tracking issue and the phase sub-issues among a repository's issues by their markers.
 * @param {import("../../tooling/scripts/import/lib/gh.mjs").Gh} gh The wrapper.
 * @returns {Promise<{tracking: number|null, phases: Record<string, number>, bodies: Record<string, string>, states: Record<string, string>}>} Issue numbers found, and each phase sub-issue's body and state.
 */
export async function findTrackingIssues(gh) {
  const listing = (await gh.api(gh.repoPath("/issues?state=all&per_page=100"), { paginate: true })) ?? [];
  let tracking = null;
  const phases = {};
  const bodies = {};
  const states = {};
  for (const issue of [...listing].sort((a, b) => a.number - b.number)) {
    if (issue.pull_request) continue;
    if (tracking === null && (issue.body ?? "").includes(TRACKING_MARKER)) tracking = issue.number;
    const phase = markedPhase(issue.body);
    if (phase && phases[phase] === undefined) {
      phases[phase] = issue.number;
      bodies[phase] = issue.body ?? "";
      states[phase] = issue.state;
    }
  }
  return { tracking, phases, bodies, states };
}

/**
 * Whether a group's tracking issue has a sub-issue for a phase. A division group's lists only what its scope delivers; an upgrade that widens it adds the rest (B52).
 * @param {{exportSource?: string, tooling: import("../../tooling/scripts/import/lib/tooling-manifest.mjs").ToolingManifest|null, phase: string}} input The group's ExportSource (default "confluence"), its installed manifest, or null when that cannot be read, and an ImportPhase value.
 * @returns {boolean} True for every phase of a group that is not division-only, otherwise whether the manifest delivers the phase; false when a division group has no manifest to say.
 */
export function hasPhaseIssue({ exportSource = "confluence", tooling, phase }) {
  return exportSource !== "division" || (tooling !== null && isDelivered(tooling, phase));
}

/**
 * Creates the tracking issue and one labelled sub-issue per ImportPhase. Issues that already exist are found by their markers and are not created again.
 * An existing phase sub-issue whose body differs from phaseIssueBody for the installed scope is updated, so an upgrade that widens the scope,
 * or adds guidance such as the expert consultation (B45), reaches repositories bootstrapped earlier.
 * A division group gets a sub-issue only for each phase its scope delivers (B52); a later upgrade that widens the scope, followed by this command, adds the rest.
 * In a confluence-and-division group with no Confluence export yet, a closed Export sub-issue is reopened, so the Confluence export can close it (B63, B53).
 * @param {{gh: import("../../tooling/scripts/import/lib/gh.mjs").Gh, groupName: string, tooling: import("../../tooling/scripts/import/lib/tooling-manifest.mjs").ToolingManifest, exportSource?: string, confluenceExported?: boolean}} options Wrapper, group name, installed manifest, the group's ExportSource (default "confluence"), and whether the checkout holds a Confluence export (default true).
 * @returns {Promise<{tracking: number, phases: Record<string, number>, created: string[], updated: string[], reopened: string[]}>} Issue numbers, the names created this time ("tracking" or a phase), the phases whose sub-issue was updated, and those reopened.
 */
export async function ensureTrackingIssues({ gh, groupName, tooling, exportSource = "confluence", confluenceExported = true }) {
  const found = await findTrackingIssues(gh);
  const created = [];
  let tracking = found.tracking;
  if (tracking === null) {
    const issue = await gh.api(gh.repoPath("/issues"), {
      method: "POST",
      body: {
        title: `Import: ${groupName}`,
        body: `${TRACKING_MARKER}\nTracking issue for the import of ${groupName}. Each import phase has a sub-issue; phase pull requests close them.`,
      },
    });
    tracking = issue.number;
    created.push("tracking");
  }
  const phases = { ...found.phases };
  const updated = [];
  for (const phase of PHASES) {
    if (phases[phase] === undefined && !hasPhaseIssue({ exportSource, tooling, phase })) continue;
    const body = phaseIssueBody(phase, isDelivered(tooling, phase));
    if (phases[phase] !== undefined) {
      if (found.bodies[phase] !== body) {
        await gh.api(gh.repoPath(`/issues/${phases[phase]}`), { method: "PATCH", body: { body } });
        updated.push(phase);
      }
      continue;
    }
    const issue = await gh.api(gh.repoPath("/issues"), {
      method: "POST",
      body: { title: `[Import] ${phase}`, body, labels: [PHASE_LABEL] },
    });
    phases[phase] = issue.number;
    created.push(phase);
    await gh.api(gh.repoPath(`/issues/${tracking}/sub_issues`), { method: "POST", body: { sub_issue_id: issue.id } });
  }
  const reopened = [];
  // A Confluence export added to a division group completes the Export phase again (B63, B53).
  if (exportSource === "confluence-and-division" && !confluenceExported && phases.Export !== undefined && found.states?.Export === "closed") {
    await gh.api(gh.repoPath(`/issues/${phases.Export}`), { method: "PATCH", body: { state: "open" } });
    reopened.push("Export");
  }
  return { tracking, phases, created, updated, reopened };
}
