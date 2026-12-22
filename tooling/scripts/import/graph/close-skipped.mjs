// Closing a skipped Graph (B25): once the Vocabulary pull request has merged with graph "skipped", the
// Graph sub-issue is closed as not planned, so Join is not held back by it.
import { phaseStatus } from "../gate/tracking.mjs";

const COMMENT = "Graph was skipped at the Vocabulary gate (graph: skipped in confluence-import.json).";

/**
 * Closes the Graph sub-issue as not planned once the Vocabulary pull request has merged with graph "skipped" (B25).
 * @param {{gh: import("../lib/gh.mjs").Gh, config: import("../lib/group-config.mjs").GroupConfig, phaseIssues: Partial<Record<string, import("../gate/tracking.mjs").PhaseIssue>>}} input Wrapper, the default branch's config and the phase issues.
 * @returns {Promise<{closed: number} | {notClosed: string}>} The closed issue, or why nothing was closed.
 */
export async function closeSkippedGraph({ gh, config, phaseIssues }) {
  if (config.graph !== "skipped") return { notClosed: `graph is ${JSON.stringify(config.graph ?? null)} on the default branch, not skipped.` };
  if (phaseStatus(phaseIssues.Vocabulary) !== "done") return { notClosed: "The Vocabulary pull request has not merged, so the Graph decision is not approved yet." };
  const graph = phaseIssues.Graph;
  if (!graph) return { notClosed: "The repository has no Graph sub-issue." };
  if (graph.state === "closed") return { notClosed: `The Graph sub-issue #${graph.number} is already closed.` };
  await gh.run(["issue", "close", String(graph.number), "--repo", gh.repo, "--reason", "not planned", "--comment", COMMENT]);
  return { closed: graph.number };
}
