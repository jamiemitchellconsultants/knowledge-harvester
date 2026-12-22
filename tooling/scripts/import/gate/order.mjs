// Phase order against the delivery scope (C9; B78, B25, U42). gate-override opens only the
// earlier-phase and Graph-decision checks; it never admits a deferred phase.
import { isDelivered } from "../lib/tooling-manifest.mjs";
import { phaseStatus } from "./tracking.mjs";

const PREREQUISITES = { Export: [], Vocabulary: ["Export"], Graph: ["Export", "Vocabulary"], Join: ["Export", "Vocabulary"] };
const OVERRIDE_LABEL = "gate-override";

/** Why a phase is not complete, for messages. */
function notDone(issue) {
  if (!issue) return "it has no sub-issue";
  if (phaseStatus(issue) === "not-planned") return `sub-issue #${issue.number} was closed as not planned`;
  return `sub-issue #${issue.number} is open`;
}

/**
 * Checks that the reviewed phase is delivered and its earlier phases are complete (B78, B25, U42).
 * - Vocabulary needs Export done.
 * - Graph and Join need Export and Vocabulary done.
 * - When Graph is delivered, Join also needs: Graph done if graph is "planned"; Graph closed as not planned if "skipped"; and otherwise a missing-decision problem.
 * - A deferred Graph adds no Join prerequisite.
 * The gate-override label turns the earlier-phase and Graph-decision problems into notes. A deferred phase stays a problem.
 * @param {{phase: string, tooling: import("../lib/tooling-manifest.mjs").ToolingManifest, phaseIssues: Partial<Record<string, import("./tracking.mjs").PhaseIssue>>, graph: unknown, labels: string[]}} input The phase, base tooling manifest, phase issues, the head config's graph value and the pull request labels.
 * @returns {{problems: string[], notes: string[]}} The result.
 */
export function checkPhaseOrder({ phase, tooling, phaseIssues, graph, labels }) {
  if (!isDelivered(tooling, phase)) {
    return {
      problems: [`The ${phase} phase is deferred in this repository's delivery scope (import/tooling.json); it cannot merge until an upgrade delivers it.`],
      notes: [],
    };
  }

  const openable = [];
  for (const required of PREREQUISITES[phase] ?? []) {
    const issue = phaseIssues[required];
    if (phaseStatus(issue) !== "done") openable.push(`${phase} needs the ${required} phase to be complete first (${notDone(issue)}).`);
  }

  if (phase === "Join" && isDelivered(tooling, "Graph")) {
    const issue = phaseIssues.Graph;
    if (graph === "planned") {
      if (phaseStatus(issue) !== "done") openable.push(`Join needs the Graph phase to be complete first (${notDone(issue)}).`);
    } else if (graph === "skipped") {
      if (issue && phaseStatus(issue) !== "not-planned") {
        openable.push(`Graph was skipped, so its sub-issue #${issue.number} must be closed as not planned before Join.`);
      }
    } else {
      openable.push("Join needs the group's Graph decision (graph: planned or skipped) in confluence-import.json.");
    }
  }

  if ((labels ?? []).includes(OVERRIDE_LABEL)) {
    return { problems: [], notes: openable.map((text) => `${OVERRIDE_LABEL}: ${text}`) };
  }
  return { problems: openable, notes: [] };
}
