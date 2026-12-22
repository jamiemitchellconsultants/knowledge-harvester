// Recording the owner team's GraphPlan for the Vocabulary pull request (B84, U42).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "../lib/canonical-json.mjs";
import { GROUP_CONFIG_FILE } from "../lib/group-config.mjs";
import { GRAPH_PLANS } from "../lib/graph-plans.mjs";
import { isDelivered } from "../lib/tooling-manifest.mjs";

export { GRAPH_PLANS };

/**
 * Records the owner team's GraphPlan in confluence-import.json, keeping every other field, and writes the file as canonical JSON (B84). It is refused while Graph is deferred, because a deferred Graph needs no decision (U42).
 * @param {{cwd: string, value: string, tooling: import("../lib/tooling-manifest.mjs").ToolingManifest}} input Repository root, the value and the installed manifest.
 * @returns {{changed: boolean} | {refused: string}} Whether the file changed, or why it was refused.
 */
export function setGraphPlan({ cwd, value, tooling }) {
  if (!isDelivered(tooling, "Graph")) return { refused: "Graph is deferred in this repository's delivery scope, so no Graph decision is needed." };
  if (!GRAPH_PLANS.includes(value)) return { refused: `graph must be planned or skipped (got ${value}).` };
  const path = join(cwd, GROUP_CONFIG_FILE);
  const before = readFileSync(path, "utf8");
  const text = canonicalJson({ ...JSON.parse(before), graph: value });
  if (text === before) return { changed: false };
  writeFileSync(path, text);
  return { changed: true };
}

/**
 * The problem that stops the Vocabulary pull request from being published when Graph is offered and no valid GraphPlan is recorded (B84).
 * @param {{tooling: import("../lib/tooling-manifest.mjs").ToolingManifest|null, config: import("../lib/group-config.mjs").GroupConfig}} input The installed manifest (null when absent, which counts as Graph deferred) and the working-tree config.
 * @returns {string|null} The problem, or null when publishing may go ahead.
 */
export function graphPlanProblem({ tooling, config }) {
  if (!tooling || !isDelivered(tooling, "Graph")) return null;
  if (GRAPH_PLANS.includes(config.graph)) return null;
  return "Graph is offered for this group, so record the decision first: node scripts/import-vocabulary.mjs graph-plan --value planned|skipped";
}
