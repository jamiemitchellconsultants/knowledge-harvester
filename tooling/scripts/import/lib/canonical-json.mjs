// Deterministic JSON: equal data always serialises to equal bytes (B16, Q6).

/**
 * Returns a copy of a JSON value with object keys sorted at every level.
 * @param {unknown} value A JSON-compatible value.
 * @returns {unknown} The sorted copy.
 */
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
  }
  return value;
}

/**
 * Serialises a JSON value with object keys sorted at every level, two-space indentation and a trailing newline, so equal data always gives equal bytes.
 * @param {unknown} value A JSON-compatible value.
 * @returns {string} The canonical text.
 */
export function canonicalJson(value) {
  return JSON.stringify(sortKeys(value), null, 2) + "\n";
}
