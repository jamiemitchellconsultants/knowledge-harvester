// The Graph decision at the Vocabulary gate (C9, B84, U42): when Graph is offered, the owner team must
// record whether it is planned or skipped, and planned needs the primary division's master list.
import { GRAPH_PLANS } from "../lib/graph-plans.mjs";

/**
 * The Graph decision check at the Vocabulary gate (B84, U42).
 * - When Graph is deferred: no requirement.
 * - When it is offered: graph must be "planned" or "skipped", and "planned" fails while the master list is unavailable.
 * @param {{graphDelivered: boolean, graph: unknown, masterList: {available: boolean, reason?: string}}} input Whether Graph is delivered, the head config's graph value and the master list result.
 * @returns {string[]} Problems.
 */
export function checkGraphDecision({ graphDelivered, graph, masterList }) {
  if (!graphDelivered) return [];
  if (!GRAPH_PLANS.includes(graph)) {
    return [`graph must be "planned" or "skipped" in confluence-import.json when Graph is offered (it is ${graph === undefined ? "absent" : JSON.stringify(graph)}).`];
  }
  if (graph === "planned" && !masterList.available) return [`graph is planned, but the master list is unavailable: ${masterList.reason}`];
  return [];
}
