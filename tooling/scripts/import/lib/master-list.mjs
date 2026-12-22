// The RelationshipMasterList reader (C12, ADR 0007): every Graph check reads the primary division's list
// through this adapter, at the commit its default branch pointed at, so only this file changes if the division
// moves the list or changes its format. The division's contract is docs/relationships.md in division-ontology.
import { isNotFound } from "./gh.mjs";

/** The primary division's real RelationshipMasterList (ADR 0007). */
export const MASTER_LIST_PATH = "relationships/master-list.json";

/** The division's test list, read only by a live acceptance install (ADR 0007). */
export const TEST_LIST_PATH = "relationships/test-list.json";

/**
 * @typedef {object} Relationship One RelationshipMasterList entry, as the division publishes it.
 * @property {string} name The entry's name, matched exactly and case-sensitively.
 * @property {string} iri The division IRI: the division's namespace followed by the name.
 * @property {string} definition Its one meaning.
 * @property {"current"|"retired"} status Only a current entry may be used by a new claim.
 * @property {string[]} alternativeIris Other IRIs that stewards reviewed as meaning exactly this relationship; empty when the file has none.
 * @property {string|null} replacedBy On a retired entry, the name of the current entry that replaces it; otherwise null.
 */

/**
 * @typedef {object} MasterListSource Where a list was read.
 * @property {string} division The primary division, "owner/repo".
 * @property {string} path MASTER_LIST_PATH or TEST_LIST_PATH.
 * @property {string} commit The commit that the division's default branch pointed at when the list was read.
 */

/**
 * Which file a repository reads: TEST_LIST_PATH when the tooling manifest carries the acceptance marker, which only the bootstrap writes; otherwise MASTER_LIST_PATH.
 * @param {import("./tooling-manifest.mjs").ToolingManifest|null} tooling The installed manifest, or null when it is absent.
 * @returns {string} The path to read.
 */
export function masterListPath(tooling) {
  return tooling?.acceptance === true ? TEST_LIST_PATH : MASTER_LIST_PATH;
}

/**
 * Parses a list file in the division's format. Only schemaVersion 1 is read. Every entry is kept, current and retired, in file order.
 * @param {string} text File contents.
 * @returns {Relationship[]} The entries.
 * @throws {Error} For invalid JSON; a schemaVersion other than 1; a relationships value that is not an array; an entry without name, iri, definition or status; a status other than current or retired; or alternativeIris that is not an array of strings.
 */
export function parseMasterList(text) {
  const data = JSON.parse(text);
  if (data?.schemaVersion !== 1) throw new Error(`schemaVersion ${JSON.stringify(data?.schemaVersion)} is not supported; only 1 is`);
  if (!Array.isArray(data.relationships)) throw new Error("relationships must be an array");
  return data.relationships.map((entry, index) => {
    const at = `relationship ${index + 1}`;
    for (const field of ["name", "iri", "definition", "status"]) {
      if (typeof entry?.[field] !== "string" || !entry[field]) throw new Error(`${at} has no ${field}`);
    }
    if (entry.status !== "current" && entry.status !== "retired") throw new Error(`${at}: status must be current or retired`);
    const alternativeIris = entry.alternativeIris ?? [];
    if (!Array.isArray(alternativeIris) || alternativeIris.some((iri) => typeof iri !== "string")) {
      throw new Error(`${at}: alternativeIris must be an array of strings`);
    }
    return {
      name: entry.name,
      iri: entry.iri,
      definition: entry.definition,
      status: entry.status,
      alternativeIris: [...alternativeIris],
      replacedBy: typeof entry.replacedBy === "string" && entry.replacedBy ? entry.replacedBy : null,
    };
  });
}

/** Decodes a contents-API file response. */
const decode = (file) => Buffer.from(file?.content ?? "", file?.encoding === "base64" ? "base64" : "utf8").toString("utf8");

/**
 * Reads the primary division's list at a pinned commit (B26, B31, B84). It resolves the division's default branch to a commit, then reads the file at that commit through the contents API.
 * @param {{gh: import("./gh.mjs").Gh, division: string|undefined, tooling?: import("./tooling-manifest.mjs").ToolingManifest|null}} input Wrapper, the primary division (the first entry of divisions) and the installed manifest, which selects the file.
 * @returns {Promise<{available: true, relationships: Map<string, Relationship>, retired: Map<string, Relationship>, entries: Relationship[], source: MasterListSource} | {available: false, reason: string}>} relationships holds the current entries by name, retired the retired entries by name, and entries every entry in file order. Unavailable, with the reason: no division, an unreadable default branch, a 404 at the commit, another read failure, an unsupported schemaVersion or a malformed file.
 */
export async function loadMasterList({ gh, division, tooling = null }) {
  if (!division) return { available: false, reason: "No primary division is configured: confluence-import.json names no target divisions." };
  let commit;
  try {
    const branch = (await gh.api(`repos/${division}`)).default_branch;
    commit = (await gh.api(`repos/${division}/commits/${encodeURIComponent(branch)}`)).sha;
  } catch (error) {
    return { available: false, reason: `The primary division ${division} could not be read: ${error.message}` };
  }
  const path = masterListPath(tooling);
  let file;
  try {
    file = await gh.api(`repos/${division}/contents/${path}?ref=${commit}`);
  } catch (error) {
    if (isNotFound(error)) return { available: false, reason: `${division} has no ${path} at ${commit}.` };
    return { available: false, reason: `${division} ${path} at ${commit} could not be read: ${error.message}` };
  }
  let entries;
  try {
    entries = parseMasterList(decode(file));
  } catch (error) {
    return { available: false, reason: `${division} ${path} at ${commit} is malformed: ${error.message}` };
  }
  const byStatus = (status) => new Map(entries.filter((entry) => entry.status === status).map((entry) => [entry.name, entry]));
  return { available: true, relationships: byStatus("current"), retired: byStatus("retired"), entries, source: { division, path, commit } };
}

/**
 * Reads the division's namespace from its division.json at a commit (ADR 0008).
 * @param {{gh: import("./gh.mjs").Gh, division: string, commit: string}} input Wrapper, the primary division and the pinned commit.
 * @returns {Promise<{namespace: string} | {unavailable: string}>} The namespace, an HTTP or HTTPS IRI; or why it could not be read.
 */
export async function loadDivisionNamespace({ gh, division, commit }) {
  let file;
  try {
    file = await gh.api(`repos/${division}/contents/division.json?ref=${commit}`);
  } catch (error) {
    if (isNotFound(error)) return { unavailable: `${division} has no division.json at ${commit}.` };
    return { unavailable: `${division} division.json at ${commit} could not be read: ${error.message}` };
  }
  let namespace;
  try {
    namespace = JSON.parse(decode(file))?.namespace;
  } catch {
    namespace = undefined;
  }
  if (typeof namespace !== "string" || !/^https?:\/\/\S+$/.test(namespace)) {
    return { unavailable: `${division} division.json at ${commit} has no HTTP or HTTPS namespace.` };
  }
  return { namespace };
}

/**
 * Names the file a check read, for stage reports and the gate's job summary.
 * @param {MasterListSource} source Where the list was read.
 * @returns {string} "<division> <path> at <commit>".
 */
export function describeMasterListSource(source) {
  return `${source.division} ${source.path} at ${source.commit}`;
}
