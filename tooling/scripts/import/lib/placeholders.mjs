/**
 * Finds every placeholder in Markdown text with its 1-based line number.
 * @param {string} markdown The text.
 * @returns {{macro: string, line: number}[]} In document order.
 */
export function findPlaceholders(markdown) {
  const found = [];
  markdown.split("\n").forEach((text, index) => {
    for (const match of text.matchAll(/\[unconverted: ([^\]]+)\]/g)) found.push({ macro: match[1], line: index + 1 });
  });
  return found;
}
