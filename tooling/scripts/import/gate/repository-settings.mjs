// Who may change the repository settings, and when (C9; B38). The Confluence selection has its own check.
import { canonicalJson } from "../lib/canonical-json.mjs";
import { GROUP_CONFIG_FILE, sourcesOf } from "../lib/group-config.mjs";

/** @typedef {import("../lib/group-config.mjs").GroupConfig} GroupConfig The group settings. */
/** @typedef {import("../lib/repository-manifest.mjs").RepositoryManifest} RepositoryManifest The ExportManifest of a repository export. */

const same = (a, b) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
const namesRepository = (config) => Boolean(config) && sourcesOf(config).includes("repository");

/**
 * Protects the repository settings (B38).
 * - Once the first export has merged, the address never changes and the repository section never goes, in any pull request.
 * - Once it has merged, the revision and the path rules change only in a repository Export pull request.
 * - A repository Export pull request's manifest has the address, revision name and rules of the group config at its head.
 * @param {{base: GroupConfig|null, head: GroupConfig|null, published: boolean, manifest: RepositoryManifest|null}} input The configs at the merge base and at the head; whether the base branch has an extract, which says that the first export has merged; and the head's manifest for a repository Export pull request, otherwise null.
 * @returns {string[]} Problems.
 */
export function checkRepositorySettings({ base, head, published, manifest }) {
  const before = published ? base?.repository : null, after = head?.repository;
  if (before && (!after || (namesRepository(base) && !namesRepository(head)))) return [`In ${GROUP_CONFIG_FILE}, the source repository cannot be removed once its export is approved.`];
  const problems = [];
  if (before && before.url !== after.url) problems.push(`In ${GROUP_CONFIG_FILE}, the source repository's address cannot change once its export is approved.`);
  if (before && !manifest && !(same(before.paths, after.paths) && before.revision === after.revision)) {
    problems.push(`In ${GROUP_CONFIG_FILE}, only a repository Export pull request may change the path rules or the revision, with an export that was made with them.`);
  }
  if (!manifest || !after) return problems;
  for (const [made, set, what] of [[manifest.source.url, after.url, "from the address"], [manifest.source.revision, after.revision, "with the revision"], [manifest.rules, after.paths, "with the path rules"]]) {
    if (!same(made, set)) problems.push(`The export was not made ${what} in ${GROUP_CONFIG_FILE}.`);
  }
  return problems;
}
