// tooling/scripts/import/lib/division-evidence.mjs
// What a division export writes beside the extract (ADR 0018): the node index and the pull request's division line.
// The command writes them and the gate reads them, so both live here.
import { canonicalJson } from "./canonical-json.mjs";

/** @typedef {{iri: string, kind: string}} IndexedNode A node beside a fact. */
/** @typedef {{schemaVersion: 1, facts: Record<string, {records: string[], nodes: IndexedNode[]}>}} NodeIndex import/division-evidence.json. */
/** @typedef {{repository: string, commit: string, sourceId: string, sourceUrl: string, sourceCommit: string}} DivisionLine The pull request body's division line. */

/** The node index beside the review records (ADR 0018). */
export const NODE_INDEX_PATH = "import/division-evidence.json";
/** The branch every division Export pull request comes from. */
export const DIVISION_EXPORT_BRANCH = "import/division-export";
/** The trailer every commit the command makes carries, with the division commit it read (ADR 0016, B58). */
export const DIVISION_TRAILER = "Division-Export";

const COMMIT = "[0-9a-f]{40}|[0-9a-f]{64}";
const LINE = new RegExp(`^Division: (\\S+)@(${COMMIT}) source (\\S+) -> (\\S+)@(${COMMIT})$`, "gm");
const TRAILER = new RegExp(`^${DIVISION_TRAILER}: (?:${COMMIT})$`, "m");

/**
 * Whether a commit message ends with the command's trailer.
 * @param {string} message The full commit message.
 * @returns {boolean} True when a "Division-Export: <40 or 64 hex>" line is in its last paragraph.
 */
export function hasDivisionTrailer(message) {
  const paragraphs = message.replaceAll("\r\n", "\n").trim().split(/\n\s*\n/);
  return TRAILER.test(paragraphs.at(-1) ?? "");
}

/**
 * The node index's text: canonical JSON.
 * @param {NodeIndex} index The index.
 * @returns {string} The text.
 */
export function renderNodeIndex(index) {
  return canonicalJson(index);
}

const closed = (value, fields, place) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${place} must be an object`);
  for (const key of Object.keys(value)) if (!fields.includes(key)) throw new Error(`unknown field ${place === "the index" ? key : `${place}.${key}`}`);
  for (const key of fields) if (!Object.hasOwn(value, key)) throw new Error(`${place === "the index" ? key : `${place}.${key}`} is missing`);
};
const nonEmptyText = (value) => typeof value === "string" && value !== "";

/**
 * Parses the node index exactly: schemaVersion 1 and facts keyed by fact id, each with at least one record id and at least one node of {iri, kind}, and no other field.
 * @param {string} text The file's text.
 * @returns {NodeIndex} The index.
 * @throws {Error} Naming the first problem by its place.
 */
export function parseNodeIndex(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("it is not JSON");
  }
  closed(value, ["schemaVersion", "facts"], "the index");
  if (value.schemaVersion !== 1) throw new Error("schemaVersion must be 1");
  closed(value.facts, Object.keys(value.facts ?? {}), "facts");
  for (const [id, entry] of Object.entries(value.facts)) {
    const place = `facts.${id}`;
    if (!/^F[1-9]\d*$/.test(id)) throw new Error(`${place} is not a fact id`);
    closed(entry, ["records", "nodes"], place);
    if (!Array.isArray(entry.records) || !entry.records.length || !entry.records.every(nonEmptyText)) throw new Error(`${place}.records must list at least one record id`);
    if (!Array.isArray(entry.nodes) || !entry.nodes.length) throw new Error(`${place}.nodes must list at least one node`);
    entry.nodes.forEach((node, index) => {
      closed(node, ["iri", "kind"], `${place}.nodes[${index}]`);
      if (!nonEmptyText(node.iri) || !nonEmptyText(node.kind)) throw new Error(`${place}.nodes[${index}] must have an iri and a kind`);
    });
  }
  return value;
}

/**
 * The pull request body's division line (ADR 0018, B12).
 * @param {DivisionLine} line What it states.
 * @returns {string} "Division: <repository>@<commit> source <sourceId> -> <sourceUrl>@<sourceCommit>".
 */
export function renderDivisionLine({ repository, commit, sourceId, sourceUrl, sourceCommit }) {
  return `Division: ${repository}@${commit} source ${sourceId} -> ${sourceUrl}@${sourceCommit}`;
}

/**
 * Every division line in a pull request body.
 * @param {string|null} body The body.
 * @returns {DivisionLine[]} The lines, in order; empty when there is none.
 */
export function parseDivisionLines(body) {
  return [...(body ?? "").replaceAll("\r\n", "\n").matchAll(LINE)]
    .map(([, repository, commit, sourceId, sourceUrl, sourceCommit]) => ({ repository, commit, sourceId, sourceUrl, sourceCommit }));
}
