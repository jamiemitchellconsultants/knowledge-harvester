// tooling/scripts/import/division/evidence.mjs
// Evidence kinds and manifest entries for a division extract (ADR 0017, B19, B20, B21). No I/O.
import { EVIDENCE_KINDS } from "../lib/evidence-kind.mjs";
import { localName } from "./wording.mjs";

/** The EvidenceKind each graph evidence role counts as, apart from selected-document, which depends on its decision (ADR 0017, B20). */
export const ROLE_KINDS = { deployment: "declared-configuration", ontology: "declared-configuration", implementation: "code", test: "code" };

/** The reason an evidence file is unused when no left-out record explains it. */
export const NOT_CITED = "No published fact cites this file.";

const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The weakest of several EvidenceKind values (B21): the last of them in EVIDENCE_KINDS' order.
 * @param {string[]} kinds At least one kind.
 * @returns {string} The weakest.
 */
export function weakestKind(kinds) {
  return [...EVIDENCE_KINDS].reverse().find((kind) => kinds.includes(kind));
}

/** A design status as the manifest records it: lower case, with every character outside a-z, 0-9 and _ as _. */
const statusToken = (iri) => (iri ? localName(iri).toLowerCase().replace(/[^a-z0-9_]/g, "_") : "unknown");

/**
 * What the source's records say about each evidence file (ADR 0017): its content id and line count, the roles it has, its EvidenceKind (the weakest of its roles' kinds, B21), and its decision status when a decision record cites it.
 * A selected document counts as reviewed-architecture only when it is evidence of a decision record whose node's design status has the local name "accepted", ignoring case; otherwise as code (B20).
 * @param {import("./projection.mjs").UsageSource} source The source.
 * @returns {{paths: Map<string, {contentId: string, lines: number, roles: string[], evidenceKind: string, decisionStatus: string|null}>, mixedRoles: {path: string, roles: string[]}[]} | {refused: string}} Paths in code point order, and those whose roles give different kinds, which one role can do: a selected document is reviewed architecture under an accepted decision and code otherwise; refused when two entries for one path give different content ids or line counts.
 */
export function pathFacts(source) {
  const nodes = new Map(source.nodes.map((node) => [node.iri, node]));
  const found = new Map();
  for (const [recordIndex, record] of source.records.entries()) {
    const decision = record.type === "decision" ? nodes.get(record.id) : null;
    const accepted = decision ? localName(decision.designStatus ?? "").toLowerCase() === "accepted" : false;
    for (const [entryIndex, entry] of record.evidence.entries()) {
      const known = found.get(entry.path);
      if (known && (known.contentId !== entry.blobId || known.lines !== entry.lineCount)) {
        return { refused: `The projection gives one evidence file two content identities or line counts (records[${recordIndex}].evidence[${entryIndex}]), so nothing was written.` };
      }
      const path = known ?? { contentId: entry.blobId, lines: entry.lineCount, roles: new Set(), kinds: new Set(), decisionStatus: null };
      path.roles.add(entry.role);
      path.kinds.add(entry.role === "selected-document" ? (accepted ? "reviewed-architecture" : "code") : ROLE_KINDS[entry.role]);
      if (decision && path.decisionStatus === null) path.decisionStatus = statusToken(decision.designStatus);
      found.set(entry.path, path);
    }
  }
  const paths = new Map();
  const mixedRoles = [];
  for (const name of [...found.keys()].sort(byCodePoint)) {
    const { contentId, lines, roles, kinds, decisionStatus } = found.get(name);
    const sortedRoles = [...roles].sort(byCodePoint);
    paths.set(name, { contentId, lines, roles: sortedRoles, evidenceKind: weakestKind([...kinds]), decisionStatus });
    if (kinds.size > 1) mixedRoles.push({ path: name, roles: sortedRoles });
  }
  return { paths, mixedRoles };
}

/**
 * The manifest's entries for every evidence file (B19, ADR 0017): exported when a published fact cites it, otherwise unused with its reason; content id and line count from the projection; encoding and last-changed date null.
 * @param {{paths: Map<string, {contentId: string, lines: number, evidenceKind: string, decisionStatus: string|null}>, cited: Set<string>, reasons: Map<string, string>}} input pathFacts' paths, the cited paths, and the reason for each path a left-out record explains.
 * @returns {import("../lib/repository-manifest.mjs").ManifestPath[]} One entry per path, in path order.
 */
export function manifestEntries({ paths, cited, reasons }) {
  return [...paths].map(([path, { contentId, lines, evidenceKind, decisionStatus }]) => ({
    path, outcome: cited.has(path) ? "exported" : "unused", reason: cited.has(path) ? null : reasons.get(path) ?? NOT_CITED,
    contentId, lines, evidenceKind, encoding: null, decisionStatus, lastChanged: null, renamedFrom: null,
  }));
}
