// How old the evidence is (B55), from the source's own history.
import { pathOf } from "./source-reader.mjs";

/** @typedef {import("./source-reader.mjs").SourceReader} SourceReader The only way to the source's contents. */

// The member's own Git settings must not hide the first commit's files or print signatures among the names.
const LOG = ["log", "-z", "--root", "--no-show-signature", "--no-color", "--no-renames", "--name-only", "--format=%x01%H%x20%as%x20%P"];
const HEADER = /^\x01[0-9a-f]{40,64} (\S*) ([0-9a-f ]*)$/;
const NEWLINE = 10;

/**
 * When each path last changed, from one walk of the history (B55).
 * - known: the author date of the newest commit that changed it;
 * - no-later-than: that commit has no parent in the clone, so the file may be older, as after a move from another version control system;
 * - a path that no commit shows is left out, and its date is unknown. So is one whose newest commit has no usable date. Git lists no files for a merge, so a path that only a merge added is one of these.
 * @param {{reader: SourceReader, commit: string, paths: string[]}} input The reader, the commit and the paths wanted.
 * @returns {Promise<Map<string, {date: string, certainty: "known"|"no-later-than"}>>} Dates as YYYY-MM-DD.
 */
export async function lastChanges({ reader, commit, paths }) {
  const wanted = new Set(paths), dates = new Map();
  if (!wanted.size) return dates;
  const history = await reader.git(...LOG, commit);
  let change = null, first = false;
  for (let start = 0, end; wanted.size && (end = history.indexOf(0, start)) !== -1; start = end + 1) {
    const header = history[start] === 1 ? HEADER.exec(history.toString("latin1", start, end)) : null;
    if (header) {
      const [, date, parents] = header;
      change = /^\d{4}-\d\d-\d\d$/.test(date) ? { date, certainty: parents ? "known" : "no-later-than" } : null;
      first = true;
      continue;
    }
    // A line break stands between a commit and the first name it lists.
    const { path } = pathOf(history.subarray(first && history[start] === NEWLINE ? start + 1 : start, end));
    first = false;
    if (wanted.delete(path) && change) dates.set(path, change);
  }
  return dates;
}
