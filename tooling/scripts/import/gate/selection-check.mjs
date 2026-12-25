// Keeps the selection fixed once Export is done (C9, B11): later phases rely on the reviewed selection.
import { GROUP_CONFIG_FILE, parseGroupConfig, selectionKey, sourcesOf } from "../lib/group-config.mjs";

/**
 * Fails a pull request that changes confluence.selection or confluence.include once Export is done (B11).
 * The head is compared with the config that the pull request began from. Compared with the base branch, a branch that is behind a selection change would be failed for a change it never made, although merging it would not undo that change.
 * A group whose config had no Confluence source when the pull request began has no selection to fix yet (B63).
 * @param {{exportDone: boolean, startConfigText: string|null, headConfigText: string|null}} input Whether the Export sub-issue is done, and the config text at the merge base and at the head.
 * @returns {string[]} Problems.
 */
export function checkFixedSelection({ exportDone, startConfigText, headConfigText }) {
  if (!exportDone) return [];
  if (headConfigText === null || headConfigText === undefined) return [`${GROUP_CONFIG_FILE} is missing at the head commit.`];
  let head;
  try {
    head = parseGroupConfig(headConfigText);
  } catch (error) {
    return [`${GROUP_CONFIG_FILE} does not parse at the head commit: ${error.message}`];
  }
  let start;
  try {
    start = parseGroupConfig(startConfigText ?? "");
  } catch {
    return [];
  }
  if (!sourcesOf(start).includes("confluence")) return [];
  if (selectionKey(start) === selectionKey(head)) return [];
  return [`The selection is fixed after export: this pull request changes confluence.selection or confluence.include in ${GROUP_CONFIG_FILE}.`];
}
