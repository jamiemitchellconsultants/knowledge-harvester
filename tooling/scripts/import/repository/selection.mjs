import { findAgentText, scanFileName, scanText } from "../lib/content-scanner.mjs";
import { decisionStatusOf, evidenceKindOf, isDecisionRecord } from "../lib/evidence-kind.mjs";
import { applyRules, areaOf, rulesWithoutMatch } from "../lib/path-rules.mjs";
import { lastChanges } from "./history.mjs";
import { definitionHash, ontologyPathIn, readOntologyTerms } from "./source-ontology.mjs";
import { countLines, decodeSource, unreadableReason } from "./source-text.mjs";

/** @typedef {import("../lib/group-config.mjs").PathRule} PathRule A configured selection rule. */
/** @typedef {import("./progress.mjs").PathState} PathState A matched path during a run. */

function classify(entry, rules, bytes, agentText) {
  const { path } = entry;
  const { encoding: named, reviewed } = rules;
  const reason = unreadableReason({ ...entry, bytes, named });
  if (reason) {
    const [rule] = scanText(reason);
    return rule ? excluded(rule) : { outcome: "unsupported", reason };
  }
  const decoded = decodeSource(bytes, named);
  if (decoded.unsupported) return { outcome: "unsupported", reason: decoded.unsupported };
  const { text, encoding } = decoded;
  const [rule] = scanText(text);
  if (rule) return excluded(rule);
  const parts = splitParts(text);
  // A split can remove context that made a value a placeholder in the complete file.
  for (const part of parts) {
    const [match] = scanPart(part.lines);
    if (match) return excluded(match);
  }
  if (findAgentText(text).length) agentText.push(path);
  const decisionStatus = isDecisionRecord(path) ? decisionStatusOf(text) : null;
  return {
    encoding, decisionStatus, evidenceKind: evidenceKindOf({ path, reviewed, decisionStatus }),
    lines: countLines(text), parts: parts.length,
  };
}

/**
 * Checks exactly the text of a part before selection and again before output.
 * @param {{text: string}[]} lines The decoded lines of the part in source order.
 * @returns {string[]} Matching rule labels without values or positions.
 */
export function scanPart(lines) {
  return scanText(lines.map((line) => line.text).join("\n"));
}

// How a path's reason starts when the scanner suspected a secret in it. Only the rule's label follows, never the value.
const SUSPECTED_SECRET = "a secret was suspected (";

function excluded(rule) {
  return { outcome: "excluded", reason: SUSPECTED_SECRET + rule + ")" };
}

/**
 * Whether a path was left out because the scanner suspected a secret in it (B28).
 * @param {{outcome: string, reason?: string}} entry A path of the manifest.
 * @returns {boolean} True for an excluded path whose reason names the scanner rule that matched.
 */
export function isSuspectedSecret({ outcome, reason }) {
  return outcome === "excluded" && typeof reason === "string" && reason.startsWith(SUSPECTED_SECRET);
}

// A failed bulk read must not make neighbouring files fail.
async function readGroup(reader, group, agentText) {
  let blobs;
  try {
    blobs = await reader.blobs(group.map(({ entry }) => entry.contentId));
  } catch {
    if (group.length > 1) {
      const half = Math.floor(group.length / 2);
      await readGroup(reader, group.slice(0, half), agentText);
      await readGroup(reader, group.slice(half), agentText);
      return;
    }
  }
  for (const { entry, rules, state } of group) {
    const bytes = blobs?.get(entry.contentId);
    Object.assign(state, bytes ? classify(entry, rules, bytes, agentText)
      : { outcome: "failed", reason: "Git could not read the file" });
  }
}

/** The most lines in one part of a file, and the most characters. */
export const PART_LINES = 800;
export const PART_CHARACTERS = 60000;
/**
 * Splits text into the parts the model reads, each within both limits. A line longer than PART_CHARACTERS is split across parts and keeps its line number.
 * @param {string} text Decoded text.
 * @returns {{first: number, last: number, lines: {number: number, text: string}[]}[]} The parts; one empty part for empty text.
 */
export function splitParts(text) {
  const parts = [];
  let lines = [], characters = 0;
  function finish() {
    parts.push({ first: lines[0]?.number ?? 1, last: lines.at(-1)?.number ?? 0, lines });
    lines = [];
    characters = 0;
  }
  const file = text.split("\n");
  if (file.at(-1) === "") file.pop();
  for (const [index, raw] of file.entries()) {
    const line = raw.endsWith("\r") && (index + 1 < file.length || text.endsWith("\n")) ? raw.slice(0, -1) : raw;
    let start = 0;
    do {
      if (lines.length === PART_LINES || (lines.length && characters + line.length - start > PART_CHARACTERS)) finish();
      let end = Math.min(start + PART_CHARACTERS, line.length);
      if (end < line.length && /[\ud800-\udbff]/.test(line[end - 1])) end--;
      lines.push({ number: index + 1, text: line.slice(start, end) });
      characters += end - start;
      start = end;
    } while (start < line.length);
  }
  finish();
  return parts;
}

async function findOntology(reader, entries) {
  const entry = entries.find(({ path, mode }) => path === "ontology.config.json" && mode.startsWith("100"));
  const bytes = entry && (await reader.blobs([entry.contentId])).get(entry.contentId);
  return ontologyPathIn({ paths: entries.map(({ path }) => path), config: bytes?.toString() ?? null });
}

// B42: a source whose terms cannot be read must not look like a source without any.
async function readOntology(reader, state, parseTurtle) {
  if (["excluded", "failed"].includes(state.outcome)) return null;
  let problem = state.reason;
  if (!problem) {
    const parser = await parseTurtle();
    const { text } = decodeSource((await reader.blobs([state.contentId])).get(state.contentId), state.encoding);
    try {
      const { namespace, terms } = readOntologyTerms({ text, parseTurtle: parser });
      return { path: state.path, namespace, terms: terms.map(({ name, description }) => ({ name, definitionHash: definitionHash(description) })) };
    } catch (error) {
      problem = error.message;
    }
  }
  Object.assign(state, {
    outcome: "failed", reason: "the InternalOntology could not be read: " + problem,
    lines: null, evidenceKind: null, encoding: null, decisionStatus: null, parts: 0,
  });
  return null;
}

/**
 * Resolves the selection at a commit and classifies every matched path (B12 to B15, B28, B56, B59). A suspected secret, in the name or the decoded text, makes the path excluded with "a secret was suspected (<rule>)". A file git cannot read is failed. The source's InternalOntology is matched and not excluded, whatever the rules say (B42). Each state says when the path last changed, where the history shows it (B55).
 * @param {{reader: import("./source-reader.mjs").SourceReader, commit: string, rules: PathRule[], parseTurtle: () => Promise<Function>}} input The reader, the commit, the rules, and a function that loads the group's kit and returns its parser, called only when the source has an InternalOntology.
 * @returns {Promise<{refused: string} | {paths: Record<string, PathState>, unmatched: {area: string, paths: number}[], agentText: string[], ontology: import("./progress.mjs").RepositoryProgress["ontology"]}>} Refused with every rule that matched nothing (B14); otherwise the states, with outcome null for a readable path, and the InternalOntology, or null when there is none or it could not be read.
 */
export async function resolveRepositorySelection({ reader, commit, rules, parseTurtle }) {
  const entries = await reader.tree(commit);
  const missed = rulesWithoutMatch(rules, entries.map(({ path }) => path));
  if (missed.length) return { refused: missed.map((rule) => rule + " matches no path").join("\n") };
  const ontologyPath = await findOntology(reader, entries);
  const paths = Object.create(null), areas = new Map(), agentText = [];
  let group = [];
  for (const entry of entries) {
    const { path, mode, contentId } = entry;
    let selection = applyRules(rules, path);
    if (path === ontologyPath && (!selection.matched || selection.excluded)) selection = { matched: true, excluded: null, reviewed: false, encoding: null };
    if (!selection.matched) {
      const area = areaOf(path);
      areas.set(area, (areas.get(area) ?? 0) + 1);
      continue;
    }
    const state = paths[path] = {
      path, outcome: null, reason: null, contentId: mode === "160000" ? null : contentId,
      lines: null, evidenceKind: null, encoding: null, decisionStatus: null, lastChanged: null,
      renamedFrom: null, parts: 0, partsRead: [], unusedReason: null,
    };
    const rule = scanFileName(path);
    if (selection.excluded) Object.assign(state, { outcome: "excluded", reason: selection.excluded });
    else if (rule) Object.assign(state, excluded(rule));
    // No citation could name such a file, so record it instead of reading it (B15, Q3).
    else if (entry.escaped) Object.assign(state, { outcome: "unsupported", reason: "its file name is not UTF-8" });
    else if (mode === "160000") Object.assign(state, classify(entry, selection, null, agentText));
    else group.push({ entry, rules: selection, state });
    if (group.length === 200) {
      await readGroup(reader, group, agentText);
      group = [];
    }
  }
  if (group.length) await readGroup(reader, group, agentText);
  for (const [path, change] of await lastChanges({ reader, commit, paths: Object.keys(paths) })) paths[path].lastChanged = { ...change };
  const ontology = ontologyPath ? await readOntology(reader, paths[ontologyPath], parseTurtle) : null;
  const unmatched = [...areas.keys()].sort().map((area) => ({ area, paths: areas.get(area) }));
  return { paths: Object.fromEntries(Object.keys(paths).sort().map((path) => [path, paths[path]])), unmatched, agentText: agentText.sort(), ontology };
}
