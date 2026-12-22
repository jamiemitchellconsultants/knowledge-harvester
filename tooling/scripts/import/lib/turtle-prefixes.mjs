/**
 * The @prefix declarations in Turtle text.
 * @param {string} ttlText Turtle.
 * @returns {Map<string, string>} Prefix ("" for the default) → IRI.
 */
export function parsePrefixes(ttlText) {
  const prefixes = new Map();
  for (const match of ttlText.matchAll(/^@prefix\s+([A-Za-z][\w-]*)?:\s*<([^>]*)>\s*\.\s*$/gm)) prefixes.set(match[1] ?? "", match[2]);
  return prefixes;
}

/**
 * The full address of a term as Turtle writes it.
 * @param {string} term ":X", "p:X" or "<iri>".
 * @param {Map<string, string>} prefixes From parsePrefixes.
 * @returns {string|null} The address; null when its prefix is undeclared.
 */
export function expandTerm(term, prefixes) {
  if (term.startsWith("<") && term.endsWith(">")) return term.slice(1, -1);
  const colon = term.indexOf(":");
  if (colon === -1) return null;
  const base = prefixes.get(term.slice(0, colon));
  return base === undefined ? null : base + term.slice(colon + 1);
}
