// Keeps the selection fixed once Export is done (C9, B11): later phases rely on the reviewed selection.
import { GROUP_CONFIG_FILE, parseGroupConfig, selectionKey, sourcesOf } from "../lib/group-config.mjs";

/**
 * Fails a pull request that changes confluence.selection or confluence.include once Export is done (B11).
 * A group whose base config has no Confluence source has no selection to fix yet (B63).
 * @param {{exportDone: boolean, baseConfigText: string|null, headConfigText: string|null}} input Whether the Export sub-issue is done, and the config text at base and head.
 * @returns {string[]} Problems.
 */
export function checkFixedSelection({ exportDone, baseConfigText, headConfigText }) {
  if (!exportDone) return [];
  if (headConfigText === null || headConfigText === undefined) return [`${GROUP_CONFIG_FILE} is missing at the head commit.`];
  let head;
  try {
    head = parseGroupConfig(headConfigText);
  } catch (error) {
    return [`${GROUP_CONFIG_FILE} does not parse at the head commit: ${error.message}`];
  }
  let base;
  try {
    base = parseGroupConfig(baseConfigText ?? "");
  } catch {
    return [];
  }
  if (!sourcesOf(base).includes("confluence")) return [];
  if (selectionKey(base) === selectionKey(head)) return [];
  return [`The selection is fixed after export: this pull request changes confluence.selection or confluence.include in ${GROUP_CONFIG_FILE}.`];
}
