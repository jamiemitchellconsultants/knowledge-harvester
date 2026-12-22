// Where cited lines are at a later commit of the source (B34, ADR 0014), by Git's own differences.
import { pathOf, splitEntries } from "./source-reader.mjs";
import { decodeSource } from "./source-text.mjs";

/** @typedef {import("./source-reader.mjs").SourceReader} SourceReader The only way to the source's contents. */
/** @typedef {import("./source-reader.mjs").TreeEntry} TreeEntry One entry of the tree at a commit. */
/** @typedef {{oldStart: number, oldCount: number, newStart: number, newCount: number}} Hunk One hunk header of a diff with no context. */

const GROUP = 200;
// The member's own Git settings must not change the answer.
const RAW = ["diff", "--raw", "-z", "-M", "-l5000", "--no-ext-diff"];
const LINES = ["diff", "-U0", "--inter-hunk-context=0", "--diff-algorithm=myers", "--text", "--ignore-cr-at-eol", "--no-ext-diff", "--no-textconv", "--no-color"];

/**
 * The hunks of a diff.
 * @param {string} diff Output of git diff -U0.
 * @returns {Hunk[]} In order.
 */
export function parseHunks(diff) {
  // Split first: a lone carriage return in the source would let a pattern for line starts match inside a line.
  return diff.split("\n").flatMap((line) => {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!header) return [];
    const [, oldStart, oldCount = 1, newStart, newCount = 1] = header;
    return [{ oldStart: Number(oldStart), oldCount: Number(oldCount), newStart: Number(newStart), newCount: Number(newCount) }];
  });
}

/**
 * Where a range of old lines is now, or null when a hunk changes, removes or splits it. An insertion between two lines of the range splits it; one just before or after it does not.
 * @param {[number, number]} lines The old range.
 * @param {Hunk[]} hunks The hunks.
 * @returns {[number, number]|null} The new range.
 */
export function moveLines([first, last], hunks) {
  let offset = 0;
  for (const { oldStart, oldCount, newCount } of hunks) {
    // With no old lines, the new ones go in after oldStart.
    const touches = oldCount === 0 ? first <= oldStart && oldStart < last : oldStart <= last && first < oldStart + oldCount;
    if (touches) return null;
    if (oldStart < first) offset += newCount - oldCount;
  }
  return [first + offset, last + offset];
}

/** A text's lines without their ends, counted as Git counts them. */
function linesOf(text) {
  const lines = text.split("\n").map((line) => line.replace(/\r$/, ""));
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * Where an identical block of lines appears exactly once, or null (ADR 0014).
 * @param {string[]} block The lines. A carriage return at the end of a line is ignored on either side.
 * @param {string} text The new file.
 * @returns {[number, number]|null} The range.
 */
export function findOnce(block, text) {
  const wanted = block.map((line) => line.replace(/\r$/, "")), lines = linesOf(text);
  let found = null;
  for (let start = 0; start + wanted.length <= lines.length; start++) {
    if (!wanted.every((line, index) => line === lines[start + index])) continue;
    if (found) return null;
    found = [start + 1, start + wanted.length];
  }
  return found;
}

/**
 * The renames that Git finds between two commits.
 * @param {SourceReader} reader The reader.
 * @param {string} from The earlier commit.
 * @param {string} to The later one.
 * @returns {Promise<Map<string, string>>} Old path to new.
 */
export async function readRenames(reader, from, to) {
  const entries = splitEntries(await reader.git(...RAW, from, to));
  const renames = new Map();
  for (let i = 0; i < entries.length;) {
    const status = entries[i].toString("latin1").split(" ").at(-1)[0];
    if (status === "R") renames.set(pathOf(entries[i + 1]).path, pathOf(entries[i + 2]).path);
    i += status === "R" || status === "C" ? 3 : 2;
  }
  return renames;
}

const isFile = (entry) => entry?.mode.startsWith("100") ?? false;

/**
 * Compares two commits of the source.
 * @param {{reader: SourceReader, from: string, to: string, encodingOf: (path: string) => string|null}} input The reader, the earlier and the later commit, and the encoding a rule names for a path.
 * @returns {Promise<{pathNow: (path: string) => string|null, where: (path: string, lines: [number, number]) => Promise<{path: string, lines: [number, number]}|null>}>}
 * pathNow gives a path's name at the later commit, following a rename Git finds, or null when it is gone. where gives the cited lines' place there, or null when they changed or went.
 */
export async function compareCommits({ reader, from, to, encodingOf }) {
  const read = async (commit) => new Map((await reader.tree(commit)).map((entry) => [entry.path, entry]));
  const before = await read(from), after = await read(to);
  // Git compares contents to find a rename, so fetch what changed on both sides together and not one file at a time.
  const changed = [[before, after], [after, before]].flatMap(([one, other]) => [...one.values()].filter((entry) => isFile(entry) && other.get(entry.path)?.contentId !== entry.contentId));
  const ids = [...new Set(changed.map(({ contentId }) => contentId))];
  for (let i = 0; i < ids.length; i += GROUP) await reader.blobs(ids.slice(i, i + GROUP));
  const renames = await readRenames(reader, from, to);

  const pathNow = (path) => renames.get(path) ?? (after.has(path) ? path : null);
  const files = new Map();
  /** How one changed file differs: its hunks and both texts, or null when either side cannot be read as text. */
  async function compareFile(path, now) {
    const one = before.get(path), other = after.get(now);
    const blobs = await reader.blobs([one.contentId, other.contentId]);
    const named = encodingOf(now) ?? encodingOf(path);
    const [old, current] = [one, other].map(({ contentId }) => decodeSource(blobs.get(contentId), named).text);
    if (old === undefined || current === undefined) return null;
    const hunks = parseHunks((await reader.git(...LINES, one.contentId, other.contentId)).toString("latin1"));
    return { hunks, old: linesOf(old), current, now: linesOf(current) };
  }

  async function where(path, lines) {
    const now = pathNow(path), one = before.get(path), other = after.get(now);
    if (now === null || !isFile(one) || !isFile(other)) return null;
    if (one.contentId === other.contentId) return { path: now, lines };
    if (!files.has(path)) files.set(path, await compareFile(path, now));
    const file = files.get(path);
    if (!file) return null;
    const block = file.old.slice(lines[0] - 1, lines[1]);
    const moved = moveLines(lines, file.hunks);
    // Git counts lines in bytes, which in UTF-16 are not always the lines that were cited, so look before trusting it.
    const same = moved !== null && block.length > 0 && block.every((line, index) => line === file.now[moved[0] - 1 + index]);
    const place = same ? moved : block.length ? findOnce(block, file.current) : null;
    return place && { path: now, lines: place };
  }

  return { pathNow, where };
}
