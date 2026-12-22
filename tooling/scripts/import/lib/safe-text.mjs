// Text that came from a source or a file, made safe to print or to put in Markdown.

/**
 * Shows terminal controls as JSON escapes and keeps line breaks and tabs.
 * @param {string} text Any text. JSON stays the same JSON.
 * @returns {string} The text, safe to print.
 */
export function visible(text) {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu,
    (character) => "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"));
}

/**
 * Escapes source metadata for a single line of terminal output.
 * @param {string} text A path or a reason from the selection.
 * @returns {string} The field with line breaks, tabs and terminal controls made visible.
 */
export function displayField(text) {
  return visible(text).replaceAll("\n", "\\n").replaceAll("\t", "\\t");
}

/**
 * Text as a Markdown code span, so that GitHub reads nothing in it as a link, a mention, a closing keyword or HTML.
 * @param {string} text Any text.
 * @returns {string} The span, on one line.
 */
export function codeSpan(text) {
  const line = displayField(text);
  const fence = "`".repeat(Math.max(0, ...[...line.matchAll(/`+/g)].map(([run]) => run.length)) + 1);
  const pad = fence.length > 1 ? " " : "";
  return fence + pad + line + pad + fence;
}

/**
 * Text in a Markdown line, shown as it is written and never read as markup.
 * @param {string} text Any text.
 * @returns {string} The text on one line, with what Markdown would act on escaped.
 */
export function markdownText(text) {
  return displayField(text).replace(/[\\`*_[\]<>|~&]/g, "\\$&");
}
