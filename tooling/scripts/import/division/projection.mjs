// tooling/scripts/import/division/projection.mjs
// The projection reader's parser (C25, ADR 0016): dist/usage.json version 1 of division-ontology's ADR 0060, read exactly.
// A problem names its place and never a value, so no text from the projection reaches a message (B42).
/** @typedef {"implementation"|"test"|"selected-document"|"ontology"|"deployment"} EvidenceRole A graph evidence role as the projection gives it. */
/**
 * @typedef {object} UsageEvidence One evidence entry of a record.
 * @property {string} path Repository-relative path in the source.
 * @property {number} startLine First line, from 1.
 * @property {number} endLine Last line, at least startLine and at most lineCount.
 * @property {string} blobId The file's Git blob id at the source commit.
 * @property {number} lineCount The file's line count at the source commit.
 * @property {EvidenceRole} role The evidence role.
 */
/**
 * @typedef {{type: "assertion", id: string, subject: string, relationship: string, object: string, basis: "direct", evidence: UsageEvidence[]} | {type: "decision", id: string, evidence: UsageEvidence[]}} UsageRecord
 * One record. An assertion names two nodes by IRI; a decision record's id is its decision node's IRI.
 */
/**
 * @typedef {object} UsageNode One node a source's records name.
 * @property {string} iri The node IRI.
 * @property {string} label Its label.
 * @property {string} kind Its kind IRI.
 * @property {string|null} denotes The concept it denotes, or null.
 * @property {string|null} designStatus A decision's design status IRI, or null.
 */
/**
 * @typedef {object} UsageSource One source of the projection.
 * @property {string} id "owner/name".
 * @property {"registered"|"granted"} origin How it joined the division.
 * @property {string} url Its repository URL.
 * @property {string} commit The full source commit the division pins.
 * @property {boolean} stale Whether the division carried an older entry.
 * @property {"available"|"unavailable"|"invalid"|"not-published"} status Its status.
 * @property {string|null} reason The reason code, or null when available.
 * @property {{inferred: number, noUsageKind: number, noCoveredEvidence: number}|null} leftOut What the division left out, or null.
 * @property {UsageNode[]} nodes The nodes its records name, by IRI.
 * @property {UsageRecord[]} records Its records, by id.
 */

import { createHash } from "node:crypto";

/** The two files the reader reads at the pinned commit, in this order, and nothing else (B10). */
export const PROJECTION_FILES = ["dist/usage.json", "dist/catalog.json"];

const REASONS = ["consent-absent", "consent-invalid", "graph-not-enabled", "graph-absent", "source-not-readable", "graph-invalid"];
const ROLES = ["implementation", "test", "selected-document", "ontology", "deployment"];
const SAFE_NAME = /^[A-Za-z][A-Za-z0-9]*$/;

class Problem extends Error {}
const fail = (message) => { throw new Problem(message); };
const check = (expected, valid) => (value, place) => { if (!valid(value)) fail(`${place} must be ${expected}`); };
const text = check("text", (value) => typeof value === "string" && value !== "");
const objectId = check("a full Git object id", (value) => typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value));
const sha256 = check("a SHA-256 hash", (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value));
const yesOrNo = check("true or false", (value) => typeof value === "boolean");
const count = check("a whole number", (value) => Number.isSafeInteger(value) && value >= 0);
const positive = check("a whole number from 1", (value) => Number.isSafeInteger(value) && value > 0);
const ownerName = check("owner/name", (value) => typeof value === "string" && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value));
const oneOf = (values) => check(`one of ${values.join(", ")}`, (value) => values.includes(value));
const orNull = (inner) => (value, place) => { if (value !== null) inner(value, place); };
const listOf = (inner) => (value, place) => {
  if (!Array.isArray(value)) fail(`${place} must be a list`);
  value.forEach((item, index) => inner(item, `${place}[${index}]`));
};
const record = (fields) => (value, place) => {
  const at = (name) => (place ? `${place}.${name}` : name);
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${place || "the file"} must be an object`);
  const unknown = Object.keys(value).find((name) => !Object.hasOwn(fields, name));
  if (unknown !== undefined) fail(SAFE_NAME.test(unknown) ? `unknown field ${at(unknown)}` : `${place || "the file"} has an unknown field`);
  for (const [name, inner] of Object.entries(fields)) {
    if (!Object.hasOwn(value, name)) fail(`${at(name)} is missing`);
    inner(value[name], at(name));
  }
};

const evidence = (value, place) => {
  record({ path: text, startLine: positive, endLine: positive, blobId: objectId, lineCount: count, role: oneOf(ROLES) })(value, place);
  if (value.endLine < value.startLine) fail(`${place}.endLine is below its startLine`);
  if (value.endLine > value.lineCount) fail(`${place}.endLine is beyond its lineCount`);
};
const assertion = record({
  type: text, id: text, subject: text, relationship: text, object: text,
  basis: (value, place) => { if (value !== "direct") fail(`${place} is not direct; only direct assertions are read`); },
  evidence: listOf(evidence),
});
const decision = record({ type: text, id: text, evidence: listOf(evidence) });
const usageRecord = (value, place) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${place} must be an object`);
  if (value.type === "assertion") return assertion(value, place);
  if (value.type === "decision") return decision(value, place);
  return fail(`${place}.type must be assertion or decision`);
};
const node = record({ iri: text, label: text, kind: text, denotes: orNull(text), designStatus: orNull(text) });
const source = record({
  id: ownerName, origin: oneOf(["registered", "granted"]), url: text, commit: objectId, stale: yesOrNo,
  status: oneOf(["available", "unavailable", "invalid", "not-published"]),
  reason: (value, place) => { if (value !== null && !REASONS.includes(value)) fail(`${place} must be null or one of ${REASONS.join(", ")}`); },
  leftOut: orNull(record({ inferred: count, noUsageKind: count, noCoveredEvidence: count })),
  nodes: listOf(node), records: listOf(usageRecord),
});
const projectionShape = record({
  schemaVersion: (value) => { if (value !== 1) fail("schemaVersion is not 1, the only version this export reads"); },
  division: record({ namespace: text }), catalog: record({ sha256 }), sources: listOf(source),
});

/** The references between parts of the file: one entry per source, and every node a record names is listed. */
function checkReferences(projection) {
  const seen = new Set();
  projection.sources.forEach(({ id, nodes, records }, index) => {
    if (seen.has(id)) fail(`sources[${index}].id repeats an earlier source`);
    seen.add(id);
    const listed = new Set(nodes.map(({ iri }) => iri));
    records.forEach((each, at) => {
      const place = `sources[${index}].records[${at}]`;
      for (const field of each.type === "assertion" ? ["subject", "object"] : ["id"]) {
        if (!listed.has(each[field])) fail(`${place}.${field} names a node that the source does not list`);
      }
    });
  });
}

/**
 * Parses dist/usage.json against version 1 exactly and checks its digest against dist/catalog.json (ADR 0016, B23, B42).
 * It refuses another schemaVersion, an unknown or missing field at any depth, a value of the wrong form, a basis other than direct, a source listed twice, a record that names a node its source does not list, and evidence whose endLine is below its startLine or beyond its lineCount.
 * @param {{usageText: string, catalogBytes: Buffer}} input The two files' bytes as read at the commit; usageText is decoded as UTF-8.
 * @returns {{projection: UsageProjection} | {problem: string}} The projection, or the first problem, "dist/usage.json: <place> ...", which never quotes a value.
 */
export function parseUsageProjection({ usageText, catalogBytes }) {
  let value;
  try {
    value = JSON.parse(usageText);
  } catch {
    return { problem: "dist/usage.json is not JSON" };
  }
  try {
    projectionShape(value, "");
    checkReferences(value);
    if (createHash("sha256").update(catalogBytes).digest("hex") !== value.catalog.sha256) fail("catalog.sha256 does not match dist/catalog.json at this commit");
    return { projection: value };
  } catch (error) {
    if (error instanceof Problem) return { problem: `dist/usage.json: ${error.message}` };
    throw error;
  }
}

/**
 * The named source's entry (B43).
 * @param {UsageProjection} projection The parsed projection.
 * @param {string} sourceId The source id in the DivisionPin.
 * @returns {UsageSource|null} The entry, or null when the projection does not list it.
 */
export function sourceEntry(projection, sourceId) {
  return projection.sources.find(({ id }) => id === sourceId) ?? null;
}
