// The ExtractionProgress records of Vocabulary and Graph, as a repository export and the gate know them too. Every
// group has this file, also one without the extraction tooling.

/** The ExtractionProgress file per phase. */
export const PROGRESS_FILES = { Vocabulary: "import/vocabulary-progress.json", Graph: "import/graph-progress.json" };

/**
 * How an item of a record is named to people: a term's canonical name, or a claim's "<subject> <relationship> <object>".
 * @param {{canonicalName?: string, subject?: string, relationship?: string, object?: string}} item A term or claim.
 * @returns {string} The name.
 */
export const recordedName = ({ canonicalName, subject, relationship, object }) => canonicalName ?? `${subject} ${relationship} ${object}`;

/**
 * An empty progress record.
 * @param {"Vocabulary"|"Graph"} phase The phase.
 * @returns {import("../extract/progress.mjs").ExtractionProgressData} The record.
 */
export function emptyProgress(phase) {
  return {
    schemaVersion: 1, phase, nextId: 1, pagesDone: [], pendingProposals: {}, accepted: {}, dropped: {}, ambiguities: {}, openQuestions: {}, closedQuestions: {},
    ...(phase === "Graph" ? { relationshipProposals: {} } : {}),
  };
}

/**
 * Reads a phase's record at a revision.
 * @param {import("./git.mjs").Git} git A wrapper on the group repository.
 * @param {string} revision A commit or ref.
 * @param {"Vocabulary"|"Graph"} phase The phase.
 * @returns {Promise<import("../extract/progress.mjs").ExtractionProgressData|null>} The record, or null when there is none.
 * @throws {Error} "<file> is not a <phase> record at <revision>" when it cannot be used. The message holds nothing from the file.
 */
export async function recordAt(git, revision, phase) {
  const text = await git.show(revision, PROGRESS_FILES[phase]);
  if (text === null) return null;
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    record = null;
  }
  if (record?.phase !== phase || !record.accepted || typeof record.accepted !== "object") throw new Error(`${PROGRESS_FILES[phase]} is not a ${phase} record at ${revision}`);
  return record;
}
