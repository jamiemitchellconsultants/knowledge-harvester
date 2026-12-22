// The division's relationship rules (ADR 0008, division-ontology docs/relationships.md): how a claim's relationship
// is written in the kit's source graph, the relationship-name declaration a granted source carries, and the three
// rules by which the division resolves a relationship IRI. In lib/ because the gate and Join need them in every scope.

/** The kit's schema namespace: a kit core relationship's IRI is this followed by its name. */
export const KIT_NAMESPACE = "https://ontology-kit.dev/schema#";

/** The membership file division-ontology reads to find a source's Turtle ontology and namespace (B40). Here because the gate checks it in every scope. */
export const MEMBERSHIP_FILE = ".division-ontology.json";

/** A granted source's relationship-name declaration, at the repository root (division-ontology docs/relationships.md). */
export const DECLARATION_FILE = ".division-relationships.json";

const HTTP_IRI = /^https?:\/\/\S+$/;

/**
 * @typedef {{iri: string, definition: null} | {iri: string, definition: import("../graph/writer.mjs").GraphBlock}} RelationshipTerm
 * How one relationship is written in the kit's Turtle: iri is the prefixed IRI for kit:relationship ("kit:<name>" or ":<name>"); definition is the local kit:GraphRelationshipDefinition block, or null for a kit relationship.
 */

/**
 * How a claim's relationship is written in the kit's source graph (ADR 0008):
 * - when one of the entry's alternativeIris is KIT_NAMESPACE followed by a name whose "kit:<name>" is in coreRelationships, that kit IRI (the first such, in alternativeIris order);
 * - otherwise ":<entry.name>", with a kit:GraphRelationshipDefinition block whose one pair is rdfs:comment "<definition> Division relationship: <iri>".
 * A kit core relationship that the entry does not list is never returned.
 * @param {{entry: import("./master-list.mjs").Relationship, coreRelationships: string[]}} input A current entry, and the kit's CORE.relationships.
 * @returns {RelationshipTerm} The term.
 * @throws {Error} "<name> is retired on the RelationshipMasterList" for a retired entry.
 */
export function relationshipTerm({ entry, coreRelationships }) {
  if (entry.status === "retired") throw new Error(`${entry.name} is retired on the RelationshipMasterList`);
  for (const alternative of entry.alternativeIris ?? []) {
    if (!alternative.startsWith(KIT_NAMESPACE)) continue;
    const kitIri = `kit:${alternative.slice(KIT_NAMESPACE.length)}`;
    if (coreRelationships.includes(kitIri)) return { iri: kitIri, definition: null };
  }
  const iri = `:${entry.name}`;
  return {
    iri,
    definition: {
      subject: iri, type: "kit:GraphRelationshipDefinition",
      pairs: [{ predicate: "rdfs:comment", object: `${entry.definition} Division relationship: ${entry.iri}`, objectType: "string" }],
    },
  };
}

/**
 * The declaration that the Graph source commit writes (ADR 0008): the group's namespace as the relationship namespace for the primary division. An existing declaration's items for other divisions are kept.
 * @param {{existing: {relationshipNames?: {division: string, namespace: string}[]}|null, divisionNamespace: string, namespace: string}} input The parsed existing file or null, the primary division's namespace from its division.json, and the group's namespace (namespaceUri in ontology.config.json).
 * @returns {{schemaVersion: 1, relationshipNames: {division: string, namespace: string}[]}} The declaration, its items sorted by division.
 */
export function buildDeclaration({ existing, divisionNamespace, namespace }) {
  const others = (Array.isArray(existing?.relationshipNames) ? existing.relationshipNames : [])
    .filter((item) => item?.division !== divisionNamespace)
    .map(({ division, namespace: ns }) => ({ division, namespace: ns }));
  const relationshipNames = [...others, { division: divisionNamespace, namespace }]
    .sort((a, b) => (a.division < b.division ? -1 : a.division > b.division ? 1 : 0));
  return { schemaVersion: 1, relationshipNames };
}

/**
 * Checks a declaration by the division's rules, and that it declares the group's namespace for the primary division. The rules:
 * - a JSON object with schemaVersion 1 and a relationshipNames array;
 * - each item an object with division and namespace strings;
 * - each division at most once;
 * - each namespace an HTTP or HTTPS IRI that is not its own division's namespace.
 * @param {{text: string|null, divisionNamespace: string, namespace: string}} input The file's text (null when missing), the primary division's namespace and the group's namespace.
 * @returns {{declared: string} | {problem: string}} The namespace declared for the primary division, or the first problem, which starts with ".division-relationships.json".
 */
export function checkDeclaration({ text, divisionNamespace, namespace }) {
  if (text === null) return { problem: `${DECLARATION_FILE} is missing.` };
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { problem: `${DECLARATION_FILE} is not valid JSON: ${error.message}` };
  }
  if (data?.schemaVersion !== 1) return { problem: `${DECLARATION_FILE}: schemaVersion must be 1.` };
  if (!Array.isArray(data.relationshipNames)) return { problem: `${DECLARATION_FILE}: relationshipNames must be an array.` };
  const seen = new Set();
  for (const [index, item] of data.relationshipNames.entries()) {
    if (typeof item?.division !== "string" || typeof item?.namespace !== "string") {
      return { problem: `${DECLARATION_FILE}: relationshipNames[${index}] needs division and namespace strings.` };
    }
    if (seen.has(item.division)) return { problem: `${DECLARATION_FILE}: relationshipNames names ${item.division} more than once.` };
    seen.add(item.division);
    if (!HTTP_IRI.test(item.namespace)) return { problem: `${DECLARATION_FILE}: relationshipNames[${index}] namespace must be an HTTP or HTTPS IRI.` };
    if (item.namespace === item.division) return { problem: `${DECLARATION_FILE}: relationshipNames[${index}] namespace must not be the division's own namespace.` };
  }
  const primary = data.relationshipNames.find((item) => item.division === divisionNamespace);
  if (!primary) return { problem: `${DECLARATION_FILE} declares no relationship namespace for the primary division's namespace ${divisionNamespace}.` };
  if (primary.namespace !== namespace) {
    return { problem: `${DECLARATION_FILE} declares ${primary.namespace} for ${divisionNamespace}, not the group's namespace ${namespace}.` };
  }
  return { declared: primary.namespace };
}

/**
 * Resolves an absolute relationship IRI to an entry by the division's three rules, in order. Each rule is tried against every entry, current and retired, before the next rule:
 * 1. the entry's iri;
 * 2. one of the entry's alternativeIris;
 * 3. declaredNamespace followed by the entry's exact, case-sensitive name.
 * @param {{iri: string, entries: import("./master-list.mjs").Relationship[], declaredNamespace: string|null}} input The IRI, every entry and the namespace declared for the primary division (null when there is no valid declaration, so rule 3 never applies).
 * @returns {import("./master-list.mjs").Relationship|null} The entry, or null when the relationship is unlisted.
 */
export function resolveRelationship({ iri, entries, declaredNamespace }) {
  return entries.find((entry) => entry.iri === iri)
    ?? entries.find((entry) => (entry.alternativeIris ?? []).includes(iri))
    ?? (declaredNamespace === null ? undefined : entries.find((entry) => `${declaredNamespace}${entry.name}` === iri))
    ?? null;
}

/**
 * Expands a prefixed IRI from the kit's Turtle.
 * @param {string} token "kit:<name>" or ":<name>".
 * @param {string} namespace The graph file's default namespace.
 * @returns {string} KIT_NAMESPACE + name, or namespace + name.
 * @throws {Error} For any other prefix.
 */
export function expandGraphIri(token, namespace) {
  if (token.startsWith("kit:")) return `${KIT_NAMESPACE}${token.slice(4)}`;
  if (token.startsWith(":")) return `${namespace}${token.slice(1)}`;
  throw new Error(`${token} is not a relationship IRI`);
}
