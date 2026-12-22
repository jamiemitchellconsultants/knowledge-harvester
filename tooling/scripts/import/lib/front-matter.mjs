// Deterministic YAML front matter for exported pages (B12, Q6): one "key: <JSON value>" line per entry,
// which is valid YAML and parses back without a YAML library.

/**
 * Renders YAML front matter with one "key: <JSON value>" line per entry, in the given order.
 * Entries whose value is undefined are skipped.
 * @param {[string, unknown][]} entries Ordered key-value pairs.
 * @returns {string} "---\n...\n---\n".
 */
export function renderFrontMatter(entries) {
  const lines = entries.filter(([, value]) => value !== undefined).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return ["---", ...lines, "---", ""].join("\n");
}

/**
 * Parses front matter written by renderFrontMatter.
 * @param {string} text A whole file.
 * @returns {{data: Record<string, unknown>, body: string}} The values, and the text after the closing "---" line. With no front matter, data is {} and body is the whole text.
 */
export function parseFrontMatter(text) {
  if (!text.startsWith("---\n")) return { data: {}, body: text };
  const end = text.indexOf("\n---", 3);
  if (end === -1 || (text[end + 4] !== "\n" && end + 4 !== text.length)) return { data: {}, body: text };
  const data = {};
  for (const line of text.slice(4, end).split("\n")) {
    const colon = line.indexOf(": ");
    if (colon === -1) continue;
    data[line.slice(0, colon)] = JSON.parse(line.slice(colon + 2));
  }
  return { data, body: text.slice(end + 5) };
}
