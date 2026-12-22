// tooling/scripts/import/division/wording.mjs
// The fixed wording of division-derived facts (ADR 0017, B22). Every word traces to the projection, and no model is involved.

// Characters a page refuses or that change what a reader sees: controls, separators and bidirectional marks.
const INVISIBLE = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu;

/**
 * The local name of an IRI: the text after its last "#" or "/" (ADR 0017).
 * @param {string} iri An IRI.
 * @returns {string} The local name, or the whole IRI when it has neither character after its first.
 */
export function localName(iri) {
  const cut = Math.max(iri.lastIndexOf("#"), iri.lastIndexOf("/"));
  return cut > 0 && cut < iri.length - 1 ? iri.slice(cut + 1) : iri;
}

/**
 * A relationship IRI as words: its local name split into lower-case words at capitals, hyphens and underscores, so "dependsOn" reads "depends on" (ADR 0017).
 * @param {string} iri The relationship IRI.
 * @returns {string} The words, separated by single spaces.
 */
export function relationshipWords(iri) {
  return localName(iri).replace(/([A-Z])/g, " $1").split(/[\s_-]+/).filter(Boolean).map((word) => word.toLowerCase()).join(" ");
}

/**
 * A label as one line a page can hold: every control character, line or paragraph separator and bidirectional mark becomes a space, runs of spaces become one, and the ends are trimmed. The page writer's own escaping does the rest (ADR 0017).
 * @param {string} label A node label from the projection.
 * @returns {string} The label on one line.
 */
export function oneLine(label) {
  return label.replace(INVISIBLE, " ").replace(/ {2,}/g, " ").trim();
}

/**
 * The statement of one record, in ADR 0017's fixed wording (B22). No model reads anything, and the same record always gives the same statement.
 * - assertion: "The repository declares that <subject label> (<subject kind>) <relationship> <object label> (<object kind>)."
 * - decision: "The repository records the decision <label>, with design status <status>." where status is the design status's local name, or "not stated".
 * @param {import("./projection.mjs").UsageRecord} record The record.
 * @param {Map<string, import("./projection.mjs").UsageNode>} nodes The source's nodes by IRI; the parser has checked that every IRI a record names is there.
 * @returns {string} One line.
 */
export function statementOf(record, nodes) {
  if (record.type === "decision") {
    const node = nodes.get(record.id);
    const status = node.designStatus ? localName(node.designStatus) : "not stated";
    return `The repository records the decision ${oneLine(node.label)}, with design status ${status}.`;
  }
  const subject = nodes.get(record.subject), object = nodes.get(record.object);
  return `The repository declares that ${oneLine(subject.label)} (${localName(subject.kind)}) ${relationshipWords(record.relationship)} ${oneLine(object.label)} (${localName(object.kind)}).`;
}
