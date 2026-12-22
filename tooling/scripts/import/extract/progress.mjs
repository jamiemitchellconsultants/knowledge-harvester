// The ExtractionProgress record (C11, B22, B61, Q5): what an extraction session has offered, accepted,
// dropped and asked, saved atomically after every change so a new session resumes with nothing accepted lost.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { canonicalJson } from "../lib/canonical-json.mjs";
import { PROGRESS_FILES, emptyProgress } from "../lib/extraction-records.mjs";

/** Re-exported from lib/extraction-records.mjs, where a repository export uses them too. */
export { PROGRESS_FILES, emptyProgress };

/**
 * @typedef {object} ExtractionProgressData
 * @property {1} schemaVersion Format version.
 * @property {"Vocabulary"|"Graph"} phase The phase.
 * @property {number} nextId The next number for an id.
 * @property {string[]} pagesDone Exported page paths whose batch is complete, sorted.
 * @property {string[]} [factsDone] Vocabulary only: ids of the ExtractedFacts whose batch is complete, sorted by number. There only once one is.
 * @property {Record<string, object>} pendingProposals Proposals or claims offered for review and not yet decided, by id.
 * @property {Record<string, object>} accepted Accepted proposals or claims, by id.
 * @property {Record<string, object>} dropped Dropped, merged-away or split-away proposals, by id, each with a "reason".
 * @property {Record<string, object>} ambiguities Ambiguities (Vocabulary) or conflicts (Graph), by id.
 * @property {Record<string, object>} openQuestions Questions marked for follow-up and not yet closed, by id.
 * @property {Record<string, object>} closedQuestions Resolved or deferred questions, by id.
 * @property {Record<string, object>} [relationshipProposals] Graph only: drafted RelationshipProposals, by id (B28).
 */

/**
 * Loads the phase's progress file, or an empty record when absent.
 * @param {string} cwd Repository root.
 * @param {"Vocabulary"|"Graph"} phase The phase.
 * @returns {ExtractionProgressData} The record.
 * @throws {Error} When the file exists but is not valid JSON, or is for another phase.
 */
export function loadProgress(cwd, phase) {
  const relative = PROGRESS_FILES[phase];
  const file = join(cwd, relative);
  if (!existsSync(file)) return emptyProgress(phase);
  let data;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${relative} is not valid JSON: ${error.message}`);
  }
  if (data?.phase !== phase) throw new Error(`${relative} is for phase ${JSON.stringify(data?.phase)}, not ${phase}`);
  return data;
}

/**
 * Saves the record atomically (write to "<file>.tmp", then rename) as canonical JSON (Q5).
 * @param {string} cwd Repository root.
 * @param {ExtractionProgressData} data The record.
 * @returns {void}
 */
export function saveProgress(cwd, data) {
  const file = join(cwd, PROGRESS_FILES[data.phase]);
  const tmp = `${file}.tmp`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(tmp, canonicalJson(data));
  renameSync(tmp, file);
}

/**
 * Allocates the next id with a prefix and advances nextId.
 * @param {ExtractionProgressData} data The record (changed in place).
 * @param {string} prefix "t" for terms, "c" for claims, "a" for ambiguities, "q" for questions, "r" for relationship proposals.
 * @returns {string} "<prefix>-<n>".
 */
export function allocateId(data, prefix) {
  const id = `${prefix}-${data.nextId}`;
  data.nextId += 1;
  return id;
}
