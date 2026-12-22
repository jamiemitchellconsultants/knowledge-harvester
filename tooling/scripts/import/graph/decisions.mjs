// The graph ReviewDecision record (C12, B54, B56, B62, ADR 0007): why each claim was accepted, the evidence and its
// basis, the master-list file and commit it was checked against, and the claims that were held.
import { claimStatement, currentBasis } from "./claims.mjs";

const claimNumber = (claim) => Number(String(claim.id).split("-")[1]);

/**
 * The graph ReviewDecision record (B54, B56, B62). It holds:
 * - the master-list file and division commit that import-graph read (ADR 0007), and the division's namespace;
 * - per accepted claim: the statement, the division IRI of its relationship, decisionReference, rationale, confidence in words and its reason, evidenceBasis (each cited line range with its basis: firsthand, documentation or inference; for a fact also its id and the source commit it was read at, at its present lines, B23, B34), limitations and any expert input link;
 * - the held claims, including those held for their conditions.
 * Field names follow the ontology's ReviewDecision. Its publishedRevision is not stored: it is the merge commit that introduced the entry, found from history (ADR 0004).
 * @param {{accepted: import("./claims.mjs").GraphClaimData[], held: ReturnType<typeof import("./held.mjs").heldClaims>, exportRevision: string, masterList: import("../lib/master-list.mjs").MasterListSource, divisionNamespace: string, relationships: Map<string, import("../lib/master-list.mjs").Relationship>}} input Context.
 * @returns {{schemaVersion: 1, phase: "Graph", exportRevision: string, masterList: {division: string, path: string, commit: string}, divisionNamespace: string, decisions: object[], heldClaims: object[]}} The record, with decisions sorted by claim id.
 */
export function buildGraphDecisions({ accepted, held, exportRevision, masterList, divisionNamespace, relationships }) {
  const decisions = [...accepted].sort((a, b) => claimNumber(a) - claimNumber(b)).map((claim) => {
    const decision = claim.decision ?? {};
    return {
      claim: claim.id,
      statement: claimStatement(claim),
      relationshipIri: relationships.get(claim.relationship)?.iri ?? null,
      decisionReference: `graph/${claim.id}`,
      rationale: decision.rationale,
      confidence: decision.confidence,
      confidenceReason: decision.confidenceReason,
      evidenceBasis: currentBasis(claim).map(({ path, startLine, endLine, basis, fact, reviewedAt }) => ({ path, startLine, endLine, basis, ...(fact ? { fact, reviewedAt } : {}) })),
      limitations: decision.limitations ?? [],
      ...(decision.expertInput ? { expertInput: decision.expertInput } : {}),
    };
  });
  return {
    schemaVersion: 1,
    phase: "Graph",
    exportRevision,
    masterList: { division: masterList.division, path: masterList.path, commit: masterList.commit },
    divisionNamespace,
    decisions,
    heldClaims: structuredClone(held),
  };
}
