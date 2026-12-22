// Which source an Export pull request is for, when it may complete the phase, and who may change the extract (C6).
import { DIVISION_SOURCES, GROUP_CONFIG_FILE, sourcesOf } from "../lib/group-config.mjs";
import { EXTRACT_FOLDER } from "../lib/repository-manifest.mjs";
import { displayField } from "../lib/safe-text.mjs";

const inExtract = (path) => path === EXTRACT_FOLDER || path.startsWith(`${EXTRACT_FOLDER}/`);
const inContent = (path) => path.startsWith("content/") && !inExtract(path);

/**
 * Which source an Export pull request is for, from what it changes since the merge base: content/_repository/ holds one export, and the rest of content/ the other.
 * Any file there counts, and not only the manifest, so that a page cannot change under the checks of the other source.
 * In a division-derived group a change in content/_repository/ is the division source, and in a division group a pull request that changes nothing in content/_repository/ but the group config is the division source too (B35).
 * @param {{changedFiles: string[], exportSource: string}} input Changed paths and the group's ExportSource.
 * @returns {{source: "confluence"|"repository"|"division"} | {problem: string}} A problem when it changes both exports, or when a repository-only or division group's pull request changes neither. With neither changed, any other group's is a Confluence one, as before.
 */
export function exportSourceOf({ changedFiles, exportSource }) {
  const repository = changedFiles.find(inExtract), confluence = changedFiles.find(inContent);
  if (repository && confluence) {
    return { problem: `This pull request changes both exports (${displayField(confluence)} and ${displayField(repository)}). Each source has its own Export pull request.` };
  }
  if (repository) return { source: DIVISION_SOURCES.includes(exportSource) ? "division" : "repository" };
  if (!confluence && DIVISION_SOURCES.includes(exportSource)) {
    return changedFiles.includes(GROUP_CONFIG_FILE) ? { source: "division" } : { problem: `This Export pull request changes no export: nothing in ${EXTRACT_FOLDER}/ differs.` };
  }
  if (!confluence && exportSource === "repository") return { problem: `This Export pull request changes no export: nothing in ${EXTRACT_FOLDER}/ differs.` };
  return { source: "confluence" };
}

/** The problem for a division Export pull request that would close the Export sub-issue of a confluence-and-division group (B53). */
export const DIVISION_NEVER_CLOSES = "This division Export pull request would close the Export sub-issue, but in a confluence-and-division group the Confluence export completes the Export phase, because division evidence feeds no later phase. Remove the Closes line.";

/**
 * The completion check (B6, B53): a pull request that closes the Export sub-issue needs the other source's manifest at the base. A division source is never waited for, and in a confluence-and-division group a division Export pull request never closes the sub-issue.
 * @param {{source: "confluence"|"repository"|"division", exportSource: string, closesExport: boolean, baseHas: {confluence: boolean, repository: boolean, division?: boolean}}} input What the pull request is for, the group's ExportSource, whether it closes the sub-issue, and which manifests the base holds.
 * @returns {string[]} One problem naming the source still to come, or DIVISION_NEVER_CLOSES, or none.
 */
export function checkExportCompletion({ source, exportSource, closesExport, baseHas }) {
  if (!closesExport) return [];
  // Division evidence feeds no later phase (ADR 0019), so the phase never waits for it, and beside Confluence it never completes the phase (B53).
  if (source === "division" && exportSource === "confluence-and-division") return [DIVISION_NEVER_CLOSES];
  return sourcesOf({ exportSource }).filter((other) => other !== source && other !== "division" && !baseHas[other])
    .map((other) => `This pull request would close the Export sub-issue, but the ${other} source has no approved export yet. Leave the sub-issue open: the pull request for the ${other} source closes it.`);
}

/**
 * The protection of the extract: only an Export pull request may change content/_repository/ (architect's call 10).
 * @param {{phase: string|null, changedFiles: string[]}} input The pull request's phase and changed paths.
 * @returns {string[]} One problem naming the first changed file, or none.
 */
export function checkExtractUntouched({ phase, changedFiles }) {
  const changed = changedFiles.find(inExtract);
  return phase === "Export" || !changed ? [] : [`${displayField(changed)} is changed, but only an Export pull request may change ${EXTRACT_FOLDER}/.`];
}
