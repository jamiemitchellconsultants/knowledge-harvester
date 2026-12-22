// tooling/scripts/import/lib/division-review.mjs
// The owner team's decisions about division-derived facts (ADR 0018): corrections, confirmations, exclusions and the source
// owner's agreement to a wider readership. Closed and canonical, so the command and the gate read it the same way.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "./canonical-json.mjs";
import { scanText } from "./content-scanner.mjs";

/**
 * @typedef {object} DivisionReview import/division-review.json: the owner team's decisions, kept across re-exports.
 * @property {1} schemaVersion Always 1.
 * @property {{factId: string, key: string, reason: string}[]} corrections Facts the team corrected, by id and fact key, with the reason (B60).
 * @property {{factId: string, key: string, record: string}[]} confirmations Facts the team confirmed, with an https link to the record (B61).
 * @property {{path: string, reason: string}[]} exclusions Evidence files the team excluded, with the reason (B62).
 * @property {{reference: string, visibility: "internal"|"public"}|null} readersApproval The source owner's agreement to a wider readership, and the group visibility it covers (B59), or null.
 */

/** Where the owner team's decisions are kept (ADR 0018). */
export const REVIEW_PATH = "import/division-review.json";

const MOST_CHARACTERS = 500;
const FACT_ID = /^F[1-9][0-9]*$/;
const KEYS = { review: ["schemaVersion", "corrections", "confirmations", "exclusions", "readersApproval"], correction: ["factId", "key", "reason"], confirmation: ["factId", "key", "record"], exclusion: ["path", "reason"], approval: ["reference", "visibility"] };

/** A review record that is not exactly version 1. Each problem names its place and never quotes a value. */
export class ReviewError extends Error {
  /** @param {string[]} problems Every problem, in file order. */
  constructor(problems) {
    super(`${REVIEW_PATH} is not a version 1 review record: ${problems.join("; ")}`);
    this.problems = problems;
  }
}

/**
 * A review record with no decisions.
 * @returns {DivisionReview} schemaVersion 1, empty lists and no readers approval.
 */
export function emptyReview() {
  return { schemaVersion: 1, corrections: [], confirmations: [], exclusions: [], readersApproval: null };
}

/**
 * Why a reason or reference cannot be recorded, or null.
 * @param {unknown} text What the member gave.
 * @param {string} field The field's name, for the message.
 * @returns {string|null} "<field> is empty", "<field> is longer than 500 characters", "<field> must be one line" or "<field> looks like it holds a secret", or null.
 */
export function noteProblem(text, field) {
  if (typeof text !== "string" || !text.trim()) return `${field} is empty`;
  if (text.length > MOST_CHARACTERS) return `${field} is longer than ${MOST_CHARACTERS} characters`;
  if (/[\r\n\u2028\u2029]/u.test(text)) return `${field} must be one line`;
  return scanText(text).length ? `${field} looks like it holds a secret` : null;
}

/** Whether a value is a fact key: canonical JSON of [statement, [[path, startLine, endLine], ...]] (plan decision). */
function isFactKey(value) {
  try {
    const [statement, citations, ...rest] = JSON.parse(value);
    return typeof statement === "string" && Array.isArray(citations) && rest.length === 0 && canonicalJson(JSON.parse(value)) === value;
  } catch {
    return false;
  }
}

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Parses import/division-review.json exactly: version 1, closed at every depth, fact ids "F" and a number, keys as fact keys, https record links, reasons and references of 1 to 500 characters on one line with no suspected secret, paths not repeated, visibility internal or public.
 * @param {string} text The file's text.
 * @returns {DivisionReview} The record.
 * @throws {ReviewError} Naming every problem by its place, such as "import/division-review.json: corrections[0].reason is empty".
 */
export function parseReview(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ReviewError([`${REVIEW_PATH} is not JSON`]);
  }
  const problems = [];
  const at = (place, problem) => problems.push(`${REVIEW_PATH}: ${place}${problem}`);
  const closed = (object, keys, place) => {
    for (const key of Object.keys(object)) if (!keys.includes(key)) at(place, place ? ` has an unknown field ${key}` : `unknown field ${key}`);
    for (const key of keys) if (!(key in object)) at(place, place ? ` is missing ${key}` : `missing field ${key}`);
  };
  if (!isRecord(value)) throw new ReviewError([`${REVIEW_PATH} must hold an object`]);
  // Another version's fields are not this version's to judge, so a wrong version is the only problem named.
  if (value.schemaVersion !== 1) throw new ReviewError([`${REVIEW_PATH}: schemaVersion must be 1`]);
  closed(value, KEYS.review, "");
  const list = (name, keys, check) => {
    if (!Array.isArray(value[name])) return at("", `${name} must be a list`);
    value[name].forEach((entry, index) => {
      const place = `${name}[${index}]`;
      if (!isRecord(entry)) return at(place, " must be an object");
      closed(entry, keys, place);
      check(entry, place);
    });
  };
  const factId = (entry, place) => { if (typeof entry.factId !== "string" || !FACT_ID.test(entry.factId)) at(place, ".factId must be F and a number"); };
  const key = (entry, place) => { if (typeof entry.key !== "string" || !isFactKey(entry.key)) at(place, ".key must be a fact key"); };
  const note = (entry, field, place) => { const problem = noteProblem(entry[field], field); if (problem) at(place, `.${problem}`); };
  list("corrections", KEYS.correction, (entry, place) => { factId(entry, place); key(entry, place); note(entry, "reason", place); });
  list("confirmations", KEYS.confirmation, (entry, place) => {
    factId(entry, place); key(entry, place);
    if (typeof entry.record !== "string" || !/^https:\/\/\S+$/.test(entry.record) || !URL.canParse(entry.record)) at(place, ".record must be an https link");
  });
  const seen = new Set();
  list("exclusions", KEYS.exclusion, (entry, place) => {
    if (typeof entry.path !== "string" || !entry.path) at(place, ".path is empty");
    else if (seen.has(entry.path)) at(place, `.path repeats ${entry.path}`);
    seen.add(entry.path);
    note(entry, "reason", place);
  });
  const approval = value.readersApproval;
  if (approval !== null && approval !== undefined) {
    if (!isRecord(approval)) at("", "readersApproval must be an object or null");
    else {
      closed(approval, KEYS.approval, "readersApproval");
      note(approval, "reference", "readersApproval");
      if (!["internal", "public"].includes(approval.visibility)) at("readersApproval", ".visibility must be internal or public");
    }
  }
  if (problems.length) throw new ReviewError(problems);
  return value;
}

/**
 * The record as canonical JSON with a final newline, its lists sorted: corrections and confirmations by factId, exclusions by path.
 * @param {DivisionReview} review The record.
 * @returns {string} The file's text.
 */
export function renderReview(review) {
  const byFact = (a, b) => Number(a.factId.slice(1)) - Number(b.factId.slice(1));
  const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const sorted = {
    schemaVersion: 1,
    corrections: [...review.corrections].sort(byFact),
    confirmations: [...review.confirmations].sort(byFact),
    exclusions: [...review.exclusions].sort(byPath),
    readersApproval: review.readersApproval,
  };
  return JSON.stringify(JSON.parse(canonicalJson(sorted)), null, 2) + "\n";
}

/**
 * Reads the record from a checkout.
 * @param {string} cwd The group repository's root.
 * @returns {DivisionReview} The record, or emptyReview() when the file does not exist.
 * @throws {ReviewError} When the file exists and is not exactly version 1.
 */
export function loadReview(cwd) {
  const file = join(cwd, REVIEW_PATH);
  return existsSync(file) ? parseReview(readFileSync(file, "utf8")) : emptyReview();
}
