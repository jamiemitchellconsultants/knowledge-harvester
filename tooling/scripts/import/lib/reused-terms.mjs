// ReusedTerms (ADR 0013): a term that the source's own ontology defines is a reference in the group's vocabulary, with
// no type and no label, so that the group declares nothing for it.

/** The start of a reference's local name. */
export const REUSED_PREFIX = "reused-";

/** What Turtle allows between < and >, after a scheme. */
const ADDRESS = /^[a-z][a-z\d+.-]*:[^\s<>"{}|\\^`\p{Cc}]+$/iu;

/**
 * The full address of a source's term.
 * @param {{name: string, namespace: string}} term The source's term and namespace.
 * @returns {string|null} The address, or null when it could not be written as a Turtle address.
 */
export function sourceTermAddress({ name, namespace }) {
  const address = namespace + name;
  return ADDRESS.test(address) ? address : null;
}

/**
 * The Turtle block for a ReusedTerm: a reference with no type and no label.
 * @param {{name: string, namespace: string}} term The source's term and namespace.
 * @returns {string} Two lines, owl:sameAs and kit:invariant, ending in " .".
 * @throws {Error} When the term's address could not be written as a Turtle address.
 */
export function reusedTermBlock(term) {
  const address = sourceTermAddress(term);
  if (!address) throw new Error(`The source's ontology gives ${term.name} an address that cannot be written as Turtle`);
  return `:${REUSED_PREFIX}${term.name} owl:sameAs <${address}> ;\n    kit:invariant "${reusedTermNote(term.name, address)}" .`;
}

/**
 * The note that says what a reference stands for.
 * @param {string} name The source term's name.
 * @param {string} address Its full address.
 * @returns {string} The note, which the kit prints in docs/ontology.md.
 */
export function reusedTermNote(name, address) {
  return `stands for \`${name}\`, defined by ${address} and reused, not redefined.`;
}

/** A reference in the vocabulary's own Turtle, as reusedTermBlock writes it. */
const REFERENCE = new RegExp(`^:${REUSED_PREFIX}([A-Za-z_][\\w-]*)\\s+owl:sameAs\\s+<[^>]+>`, "gm");

/**
 * The names that a vocabulary refers to, read from its text alone.
 * @param {string} ttlText The vocabulary's Turtle.
 * @returns {string[]} Names, in the order of the file.
 */
export function referencedNames(ttlText) {
  return [...ttlText.matchAll(REFERENCE)].map(([, name]) => name);
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * The references a vocabulary holds.
 * @param {{subject: string, predicate: string, object: string}[]} triples From the kit's parser.
 * @returns {{name: string, sourceTerm: string}[]} Each reference's name and the full address it stands for, sorted by name. One that stands for nothing has an empty address, and one that stands for several is there once for each.
 */
export function readReusedTerms(triples) {
  const start = `:${REUSED_PREFIX}`;
  const bySubject = Map.groupBy(triples.filter(({ subject }) => subject.startsWith(start)), ({ subject }) => subject);
  return [...bySubject].flatMap(([subject, about]) => {
    const name = subject.slice(start.length);
    const links = about.filter(({ predicate }) => predicate === "owl:sameAs").map(({ object }) => object.replace(/^<(.*)>$/, "$1"));
    return (links.length ? links : [""]).map((sourceTerm) => ({ name, sourceTerm }));
  }).sort(byName);
}

/**
 * The terms a vocabulary declares: every class in its own namespace.
 * @param {{subject: string, predicate: string, object: string}[]} triples From the kit's parser.
 * @returns {string[]} Names, sorted.
 */
export function declaredTerms(triples) {
  const classes = triples.filter(({ subject, predicate, object }) => /^:./.test(subject) && predicate === "a" && object === "owl:Class");
  return [...new Set(classes.map(({ subject }) => subject.slice(1)))].sort();
}
