// tooling/scripts/import/lib/division-review.mjs
// The owner team's decisions about division-derived facts (ADR 0018): corrections, confirmations, exclusions and the source
// owner's agreement to a wider readership. Closed and canonical, so the command and the gate read it the same way.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "./canonical-json.mjs";
import { scanText } from "./content-scanner.mjs";
import { INVISIBLE } from "./extract-page.mjs";

/**
 * @typedef {object} Decision What the team said about a correction or an exclusion (B64, B65, B66).
 * @property {string|null} reason Why, on one line, or null when no reason was given.
 * @property {string|null} ask Who to ask about it, or null when that was not recorded.
 * @property {string|null} decidedOn The date it was first recorded, YYYY-MM-DD in UTC, or null when that was not recorded.
 */

/**
 * @typedef {object} DivisionReview import/division-review.json: the owner team's decisions, kept across re-exports.
 * @property {2} schemaVersion Always 2: a version 1 file is read as version 2, with ask and decidedOn null.
 * @property {({factId: string, key: string} & Decision)[]} corrections Facts the team corrected, by id and fact key (B64).
 * @property {{factId: string, key: string, record: string}[]} confirmations Facts the team confirmed, with an https link to the record (B61).
 * @property {({path: string} & Decision)[]} exclusions Evidence files the team excluded (B66).
 * @property {{reference: string, visibility: "internal"|"public"}|null} readersApproval The source owner's agreement to a wider readership, and the group visibility it covers (B59), or null.
 */

/** Where the owner team's decisions are kept (ADR 0018). */
export const REVIEW_PATH = "import/division-review.json";

const MOST_CHARACTERS = 500;
const FACT_ID = /^F[1-9][0-9]*$/;
const KEYS = { review: ["schemaVersion", "corrections", "confirmations", "exclusions", "readersApproval"], correction: ["factId", "key"], confirmation: ["factId", "key", "record"], exclusion: ["path"], approval: ["reference", "visibility"] };
// What each version of the file says about a correction or an exclusion (ADR 0018).
const DECISION_KEYS = { 1: ["reason"], 2: ["reason", "ask", "decidedOn"] };

/** What the extract and the pull request say when a decision has no reason (B64, B66). */
export const NO_REASON = "No reason given.";

/** The reason of a fact superseded because the source's knowledge graph stopped making its assertion while its files stayed the same (B50, ADR 0017). The export writes it, not the owner team, so no correction in the review record stands behind it. */
export const GRAPH_DROPPED = "The source's knowledge graph no longer makes this assertion.";

/** A review record that is not exactly version 1 or 2. Each problem names its place and never quotes a value. */
export class ReviewError extends Error {
  /** @param {string[]} problems Every problem, in file order. */
  constructor(problems) {
    super(`${REVIEW_PATH} is not a review record this tooling can read: ${problems.join("; ")}`);
    this.problems = problems;
  }
}

/**
 * A review record with no decisions.
 * @returns {DivisionReview} schemaVersion 2, empty lists and no readers approval.
 */
export function emptyReview() {
  return { schemaVersion: 2, corrections: [], confirmations: [], exclusions: [], readersApproval: null };
}

/**
 * Why a reference or a record link cannot be recorded, or null.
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

/**
 * A reason, or who to ask, as it is recorded (B64, B65, ADR 0018): line breaks and tabs become spaces, characters that a page may not hold are left out, the ends are trimmed, and a blank text is null. It has no length limit.
 * A text that is already recorded keeps its outer spaces: the first version of the command published them, and what a merged fact says cannot change.
 * @param {string|null} text What the member gave, or what the file holds.
 * @param {string} field The field's name, for the message.
 * @param {{stored?: boolean}} [options] stored is true for a text read from the file (default false).
 * @returns {{note: string|null, problem: string|null}} The text on one line or null, and "<field> looks like it holds a secret (<rules>)" or null. The message never holds the text.
 */
export function readNote(text, field, { stored = false } = {}) {
  const line = (text ?? "").replace(/[\s\u0085]+/gu, (space) => (/[\t\n\v\f\r\u0085\u2028\u2029]/u.test(space) ? " " : space)).replace(new RegExp(INVISIBLE.source, "gu"), "");
  const note = line.trim() ? (stored ? line : line.trim()) : null;
  const rules = note === null ? [] : scanText(note);
  return { note, problem: rules.length ? `${field} looks like it holds a secret (${rules.join(", ")})` : null };
}

/**
 * A decision's reason as the extract and the pull request show it (B64, B66).
 * @param {string|null} reason The recorded reason.
 * @returns {string} The reason, or NO_REASON.
 */
export function shownReason(reason) {
  return reason ?? NO_REASON;
}

/**
 * Who to ask about a decision and when it was made, for a reader (B65).
 * @param {{ask: string|null, decidedOn: string|null}} decision The recorded values.
 * @param {(name: string) => string} show How the name is written: codeSpan in Markdown, so that nobody is notified, and displayField elsewhere.
 * @returns {string} "ask <name>, <date>", with "who to ask was not recorded" or "date not recorded" in place of a null, and "who to ask and when were not recorded" for two.
 */
export function askNote({ ask, decidedOn }, show) {
  if (ask === null && decidedOn === null) return "who to ask and when were not recorded";
  return `${ask === null ? "who to ask was not recorded" : `ask ${show(ask)}`}, ${decidedOn ?? "date not recorded"}`;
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

/** Whether a text is a real date as YYYY-MM-DD. */
function isDate(text) {
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Parses import/division-review.json exactly: version 1 or 2, closed at every depth, fact ids "F" and a number, keys as fact keys, https record links, references of 1 to 500 characters on one line, reasons and who to ask as readNote reads them, dates as YYYY-MM-DD, no suspected secret, paths not repeated, visibility internal or public.
 * A version 1 file gives the same decisions with ask and decidedOn null (B65).
 * @param {string} text The file's text.
 * @returns {DivisionReview} The record.
 * @throws {ReviewError} Naming every problem by its place, such as "import/division-review.json: corrections[0].factId must be F and a number".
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
  // Another version's fields are not these versions' to judge, so a wrong version is the only problem named.
  if (![1, 2].includes(value.schemaVersion)) throw new ReviewError([`${REVIEW_PATH}: schemaVersion must be 1 or 2`]);
  const decisionKeys = DECISION_KEYS[value.schemaVersion];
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
  // A hand edit may leave a reason blank or on several lines, so it is put on one line as the command would.
  const decision = (entry, place) => {
    for (const field of ["reason", "ask"]) {
      if (entry[field] !== undefined && entry[field] !== null && typeof entry[field] !== "string") { at(place, `.${field} must be text or null`); continue; }
      const { note: read, problem } = readNote(entry[field] ?? null, field, { stored: true });
      if (problem) at(place, `.${problem}`);
      entry[field] = read;
    }
    entry.decidedOn ??= null;
    if (entry.decidedOn !== null && !isDate(entry.decidedOn)) at(place, ".decidedOn must be a date as YYYY-MM-DD, or null");
  };
  list("corrections", [...KEYS.correction, ...decisionKeys], (entry, place) => { factId(entry, place); key(entry, place); decision(entry, place); });
  list("confirmations", KEYS.confirmation, (entry, place) => {
    factId(entry, place); key(entry, place);
    if (typeof entry.record !== "string" || !/^https:\/\/\S+$/.test(entry.record) || !URL.canParse(entry.record)) at(place, ".record must be an https link");
  });
  const seen = new Set();
  list("exclusions", [...KEYS.exclusion, ...decisionKeys], (entry, place) => {
    if (typeof entry.path !== "string" || !entry.path) at(place, ".path is empty");
    else if (seen.has(entry.path)) at(place, `.path repeats ${entry.path}`);
    seen.add(entry.path);
    decision(entry, place);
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
  return { ...value, schemaVersion: 2 };
}

/**
 * The record as version 2, in canonical JSON with a final newline, its lists sorted: corrections and confirmations by factId, exclusions by path.
 * @param {DivisionReview} review The record.
 * @returns {string} The file's text.
 */
export function renderReview(review) {
  const byFact = (a, b) => Number(a.factId.slice(1)) - Number(b.factId.slice(1));
  const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const sorted = {
    schemaVersion: 2,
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
 * @throws {ReviewError} When the file exists and is not exactly version 1 or 2.
 */
export function loadReview(cwd) {
  const file = join(cwd, REVIEW_PATH);
  return existsSync(file) ? parseReview(readFileSync(file, "utf8")) : emptyReview();
}
