import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { canonicalJson } from "../lib/canonical-json.mjs";
import { scanText } from "../lib/content-scanner.mjs";
import { HelperError } from "./cli-support.mjs";

/** @typedef {import("../lib/group-config.mjs").PathRule} PathRule A configured selection rule. */
/**
 * @typedef {ManifestPath & {parts: number, partsRead: number[], unusedReason: string|null, unchangedParts?: number}} PathState
 * A path during a run. outcome is null while the path is readable and nothing is decided. parts is how many parts the model must read, 0 when it need not read the path. unchangedParts is there only for a path that the approved export already read, and says how many parts it has.
 */
/**
 * @typedef {FactData & {status: "offered"|"accepted", published: boolean, publishedCitations?: FactCitation[], aboutDecision: boolean, replaces: string[]}} WorkingFact
 * A fact during a run. published means that an earlier export holds it; publishedCitations are then the ones it has there, when the run gave it new ones. replaces names the superseded facts it stands in for.
 */
/**
 * @typedef {object} RepositoryProgress import/repository-progress.json.
 * @property {1} schemaVersion Format version.
 * @property {"Export"} phase The phase.
 * @property {number} nextFact The next free fact number.
 * @property {{kind: "first"|"re-export"|"correction", status: "open"|"published", url: string, revision: string, configuredRevision?: string, commit: string, previousCommit: string|null, previousExtract?: string, earlierCommitGone?: true, rules: PathRule[], scanner: number, topics: number}|null} run The current run. configuredRevision preserves the configured default when --revision overrides it. previousExtract is Git's id for the approved content/_repository/ that the run started from; it is absent for a first export. earlierCommitGone is there when the approved commit could no longer be read (B40).
 * @property {Record<string, PathState>} paths Every matched path.
 * @property {{area: string, paths: number}[]} unmatched Paths no rule matched.
 * @property {{path: string, part: number}[]} batch The batch given out and not yet done.
 * @property {Record<string, WorkingFact>} facts Facts by id.
 * @property {Record<string, GapData>} gaps Gaps by topic.
 * @property {{facts: string[], summary: string}[]} disagreements Recorded disagreements.
 * @property {RepositoryManifest["ontology"]} ontology The source's InternalOntology.
 * @property {string[]} agentText Paths that hold text addressed to an AI agent.
 */

function assertSafe(value) {
  if (typeof value === "string") {
    const [rule] = scanText(value);
    if (rule) throw new HelperError("a suspected secret (" + rule + ") would have been saved; nothing was written");
  } else if (value && typeof value === "object") {
    for (const [key, field] of Object.entries(value)) {
      assertSafe(key);
      assertSafe(field);
    }
  }
}

function unusable(problem) {
  return new HelperError(REPOSITORY_PROGRESS_FILE + " " + problem + ". Restore it from a copy, or use abandon to discard the run and start again.");
}

/** The repository export's ExtractionProgress file. */
export const REPOSITORY_PROGRESS_FILE = "import/repository-progress.json";
/**
 * An empty record.
 * @returns {RepositoryProgress} run is null, nextFact is 1 and every collection is empty.
 */
export function emptyRepositoryProgress() {
  return {
    schemaVersion: 1, phase: "Export", nextFact: 1, run: null, paths: {}, unmatched: [], batch: [],
    facts: {}, gaps: {}, disagreements: [], ontology: null, agentText: [],
  };
}

/**
 * Reads a record from its text.
 * @param {string} text The file.
 * @returns {RepositoryProgress} The record.
 * @throws {HelperError} When the text is not JSON or not a repository export's record.
 */
export function parseRepositoryProgress(text) {
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    throw unusable("could not be read");
  }
  const object = (value) => value && typeof value === "object" && !Array.isArray(value);
  if (record?.schemaVersion !== 1 || record.phase !== "Export" || !Number.isSafeInteger(record.nextFact)
      || ![record.paths, record.facts, record.gaps].every(object)
      || ![record.batch, record.unmatched, record.disagreements, record.agentText].every(Array.isArray)
      || (record.run !== null && (!["open", "published"].includes(record.run?.status)
        || !Array.isArray(record.run.rules) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(record.run.commit)))) {
    throw unusable("is not a repository export's record");
  }
  return record;
}

/**
 * Loads the record, or an empty one when the file is absent.
 * @param {string} cwd The group checkout.
 * @returns {RepositoryProgress} The record.
 * @throws {HelperError} When the file is not JSON or not a repository export's record.
 */
export function loadRepositoryProgress(cwd) {
  let text;
  try {
    text = readFileSync(join(cwd, REPOSITORY_PROGRESS_FILE), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return emptyRepositoryProgress();
    throw unusable("could not be read");
  }
  return parseRepositoryProgress(text);
}

/**
 * Saves the record atomically as canonical JSON (Q4). It refuses to write a suspected secret.
 * @param {string} cwd The group checkout.
 * @param {RepositoryProgress} progress The record.
 * @returns {void}
 * @throws {HelperError} "a suspected secret (<rule>) would have been saved; nothing was written".
 */
export function saveRepositoryProgress(cwd, progress) {
  assertSafe(progress);
  const json = canonicalJson(progress);
  assertSafe(json);
  const file = join(cwd, REPOSITORY_PROGRESS_FILE);
  const temporary = file + "." + randomUUID();
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(temporary, json, { flag: "wx", mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}
