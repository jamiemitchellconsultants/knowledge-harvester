// The Graph gate's relationship checks (C9, B31, ADR 0007, ADR 0008). The gate resolves each relationship the way
// the primary division will, by the three rules in division-ontology docs/relationships.md, against the list at the
// division's current commit, so a relationship retired since import-graph read the list fails here.
import { describeMasterListSource } from "../lib/master-list.mjs";
import { checkDeclaration, expandGraphIri, resolveRelationship } from "../lib/division-relationships.mjs";
import { CLAIMS_FILE } from "../lib/graph-kit.mjs";

/** The import's claims file under the graph root, which the gate reads at the head. */
export const CLAIMS_FILE_NAME = CLAIMS_FILE;

const ASSERTION_PREFIX = ":assertion-";
const LIST = "the primary division's RelationshipMasterList";

/**
 * The Graph gate's relationship checks (B31, ADR 0007, ADR 0008).
 * 1. Fails alone when the master list is unavailable, the division's namespace is unavailable, or the claims file is missing at the head.
 * 2. Fails a missing or invalid .division-relationships.json (checkDeclaration). Resolution then runs with no declared namespace.
 * 3. Expands each kit:GraphAssertion's kit:relationship in the claims file and resolves it with resolveRelationship against every entry. It names each claim whose relationship is unlisted, or resolves to a retired entry, with the entry's replacement.
 * 4. Does the same for the assertions in every other Turtle file of the graph, naming the file, because the kit and the division read every one of them as the published graph. One that does not parse is a problem.
 * 5. Fails each vocabulary term whose IRI (namespace + name) is the declared namespace followed by an entry's name.
 * @param {{claimsTtl: string|null, otherFiles?: {path: string, text: string}[], declarationText: string|null, vocabularyNames: string[], namespace: string, masterList: Awaited<ReturnType<typeof import("../lib/master-list.mjs").loadMasterList>>, divisionNamespace: {namespace: string}|{unavailable: string}, parseGraphTurtle: Function}} input The head's claims file, the graph's other Turtle files at the head (default none; graphFilesAt lists them), the declaration, the local names of the head's vocabulary terms, the group's namespaceUri, the list read now, the division's namespace at that commit and the kit's parser from the base checkout.
 * @returns {string[]} Problems, in this order: the declaration, then claims in file order, the claims file first and then the other files in the order given, then vocabulary terms in the order given.
 * @throws {Error} When the claims file does not parse with the kit's parser.
 */
export function checkGraphRelationships({ claimsTtl, otherFiles = [], declarationText, vocabularyNames, namespace, masterList, divisionNamespace, parseGraphTurtle }) {
  if (!masterList.available) return [`The RelationshipMasterList is unavailable: ${masterList.reason}`];
  if (!("namespace" in divisionNamespace)) return [`The primary division's namespace is unavailable: ${divisionNamespace.unavailable}`];
  if (claimsTtl === null) return ["The import's claims file is missing at the head commit."];

  const problems = [];
  const declaration = checkDeclaration({ text: declarationText, divisionNamespace: divisionNamespace.namespace, namespace });
  if ("problem" in declaration) problems.push(declaration.problem);
  const declared = "declared" in declaration ? declaration.declared : null;

  /** Resolves every assertion of one parsed file; where is "" for the claims file and " in <path>" for another. */
  const resolve = (graph, where) => {
    for (const block of graph.blocks) {
      if (block.type !== "kit:GraphAssertion") continue;
      const token = block.pairs.find((pair) => pair.predicate === "kit:relationship")?.object;
      if (typeof token !== "string") continue;
      const claim = `${block.subject.startsWith(ASSERTION_PREFIX) ? block.subject.slice(ASSERTION_PREFIX.length) : block.subject}${where}`;
      let iri;
      try {
        iri = expandGraphIri(token, graph.namespace);
      } catch (error) {
        problems.push(`Claim ${claim}: ${error.message}.`);
        continue;
      }
      const entry = resolveRelationship({ iri, entries: masterList.entries, declaredNamespace: declared });
      if (!entry) problems.push(`Claim ${claim} uses ${iri}, which is not on ${LIST}.`);
      else if (entry.status === "retired") {
        problems.push(entry.replacedBy
          ? `Claim ${claim} uses ${iri}, which resolves to ${entry.name}, retired on ${LIST}; use ${entry.replacedBy} instead.`
          : `Claim ${claim} uses ${iri}, which resolves to ${entry.name}, retired on ${LIST}, with no replacement.`);
      }
    }
  };
  resolve(parseGraphTurtle(claimsTtl, CLAIMS_FILE), "");
  for (const { path, text } of otherFiles) {
    let graph;
    try {
      graph = parseGraphTurtle(text, path);
    } catch (error) {
      problems.push(`${path} does not parse at the head commit: ${error.message}`);
      continue;
    }
    resolve(graph, ` in ${path}`);
  }

  if (declared !== null) {
    for (const name of vocabularyNames) {
      const termIri = `${namespace}${name}`;
      const entry = masterList.entries.find((candidate) => `${declared}${candidate.name}` === termIri);
      if (entry) {
        problems.push(`Vocabulary term ${termIri} is the declared relationship namespace followed by the RelationshipMasterList entry ${entry.name}, so the division would read it as that relationship.`);
      }
    }
  }
  return problems;
}

/**
 * The job-summary note naming the list the gate read (ADR 0007).
 * @param {import("../lib/master-list.mjs").MasterListSource} source Where the list was read.
 * @returns {string} The note.
 */
export function graphSourceNote(source) {
  return `Relationships were checked against ${describeMasterListSource(source)}, the primary division's current commit. A relationship retired since import-graph read the list fails here.`;
}
