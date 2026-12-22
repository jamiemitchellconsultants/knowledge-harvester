import { readFileSync } from "node:fs";

const rules = JSON.parse(readFileSync(new URL("./secret-rules.json", import.meta.url)));
const compile = (list, flags) => list.map(({ label, pattern }) => ({ label, pattern: new RegExp(pattern, flags) }));
const fileNames = compile(rules.fileNames, "i");
const content = compile(rules.content);
const agentText = compile(rules.agentText, "i");

function labels(list, text) {
  return new Set(list.filter(({ pattern }) => pattern.test(text)).map(({ label }) => label));
}

function placeholder(value, address = false) {
  // A URL escape is part of a password. A variable such as %DB_PASSWORD% still has a bare percent sign.
  const variable = address ? /%(?![a-f0-9]{2})/i.test(value) : value.includes("%");
  return variable || value.startsWith("$") || /\$\{|\{\{|[<(]/.test(value) || /^(.)\1*$/u.test(value)
    || /^(changeme|password|example|placeholder|string|secret|xxxxxxxx)$/i.test(value);
}

function passwordInAddress(text) {
  for (const [, value] of text.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:([^\s@/]+)@/gi)) {
    if (!placeholder(value, true)) return true;
  }
  return false;
}

function literalPassword(text) {
  // Match the name separately so that other assignments cannot consume a later match.
  const names = /[\w.-]+/g;
  const assignment = /(?:["']?\s*[:=]\s*|["']\s+value\s*=\s*)(["']?)([^\s"';<]{8,})/iy;
  for (const match of text.matchAll(names)) {
    if (!/password|passwd|pwd|secret|token|api_?key/i.test(match[0])) continue;
    assignment.lastIndex = match.index + match[0].length;
    const result = assignment.exec(text);
    if (result && (result[1] || /\d/.test(result[2])) && !placeholder(result[2])) return true;
  }
  for (const [, value] of text.matchAll(/\bIDENTIFIED\s+BY\s+'([^']{8,})'/gi)) {
    if (!placeholder(value)) return true;
  }
  return false;
}

/** The version of the secret rules; a manifest records the version an export used (ADR 0010). */
export const SCANNER_VERSION = rules.version;
/**
 * The rule that a file name matches, such as "private key file" (B28).
 * @param {string} path The path.
 * @returns {string|null} The rule's label, or null.
 */
export function scanFileName(path) {
  return fileNames.find(({ pattern }) => pattern.test(path))?.label ?? null;
}

/**
 * The labels of every secret rule that a text matches (B28). The value and its place are never returned.
 * @param {string} text Any text.
 * @returns {string[]} Sorted unique labels; empty when nothing is suspected.
 */
export function scanText(text) {
  const found = labels(content, text);
  // These two are code and not data, so no version of the rules goes without them.
  if (passwordInAddress(text)) found.add("password in an address");
  if (literalPassword(text)) found.add("literal password");
  return [...found].sort();
}

/**
 * The labels of every pattern for text addressed to an AI agent that a text matches (B29).
 * @param {string} text Any text.
 * @returns {string[]} Sorted unique labels.
 */
export function findAgentText(text) {
  return [...labels(agentText, text)].sort();
}

/**
 * Whether a statement repeats three or more consecutive non-blank lines of a source (B27, Q2). White space is evened out on both sides, and a line of fewer than 3 letters or digits does not count as a line. Lines of two or more words are also found in another case or when other punctuation joins them; shorter ones are not, because a statement may list names that the source lists.
 * @param {string} statement The fact's statement.
 * @param {string} source The source file's text.
 * @returns {boolean} True when it does.
 */
export function repeatsSource(statement, source) {
  const even = (text) => text.trim().replace(/\s+/gu, " ");
  const words = (text) => text.replace(/[^\p{L}\p{N}]+/gu, " ").trim().toLowerCase();
  // A run is only worth joining while the statement holds each of its lines.
  const search = (normalize, counts) => {
    const normalized = normalize(statement);
    let run = [];
    return (line) => {
      const text = normalize(line);
      run = counts(text) && normalized.includes(text) ? [...run.slice(-2), text] : [];
      return run.length === 3 && normalized.includes(run.join(" "));
    };
  };
  const exact = search(even, () => true), joined = search(words, (text) => text.includes(" "));
  for (const line of source.split("\n")) {
    if (line.replace(/[^\p{L}\p{N}]/gu, "").length < 3) continue;
    const found = [exact(line), joined(line)];
    if (found.includes(true)) return true;
  }
  return false;
}
