// Carrying on from the revision under review, so that the team can apply review comments to it (B41).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createGit } from "../lib/git.mjs";
import { canonicalJson } from "../lib/canonical-json.mjs";
import { GROUP_CONFIG_FILE, parseGroupConfig, repositoryKey } from "../lib/group-config.mjs";
import { HelperError, InputError } from "./cli-support.mjs";
import { REPOSITORY_EXPORT_BRANCH, fetchBranch } from "./group-repository.mjs";
import { REPOSITORY_PROGRESS_FILE, parseRepositoryProgress } from "./progress.mjs";
import { configForRun, findOpenRepositoryPr } from "./publish.mjs";
import { publishedFacts } from "./re-export.mjs";

/** @typedef {import("./progress.mjs").RepositoryProgress} RepositoryProgress The saved export. */
/** @typedef {import("../lib/extract-store.mjs").ExtractData} ExtractData Everything in content/_repository/ at one revision. */

/**
 * Opens a published record again. What publishing left out or worked out is put back, from the approved extract, as it was before: the citations that a published fact was approved with, the replacements that were approved, and the superseded facts that could go.
 * @param {RepositoryProgress} record The record that a pull request holds.
 * @param {ExtractData|null} previous The approved extract that its run started from, or null for a first export.
 * @returns {RepositoryProgress} A new record of an open run, with every fact accepted.
 */
export function reopenRecord(record, previous) {
  const facts = Object.fromEntries(Object.entries(record.facts).map(([id, fact]) => {
    const approved = fact.published ? previous?.facts.get(id) : undefined;
    const open = structuredClone({ ...fact, status: "accepted" });
    if (approved && !fact.superseded && canonicalJson(approved.citations) !== canonicalJson(fact.citations)) open.publishedCitations = structuredClone(approved.citations);
    if (fact.superseded) open.superseded.replacements = [...(approved?.superseded?.replacements ?? [])];
    return [id, open];
  }));
  for (const [id, fact] of Object.entries(previous ? publishedFacts(previous) : {})) facts[id] ??= fact;
  return { ...record, facts, batch: [], run: { ...record.run, status: "open" } };
}

/** The group config for the run, when the checkout's differs from it, or null. A change of the member's own is never overwritten. */
async function settingsFor({ cwd, git, run }) {
  const text = readFileSync(join(cwd, GROUP_CONFIG_FILE), "utf8"), wanted = configForRun(text, run);
  if (wanted === text) return null;
  const committed = await git.show("HEAD", GROUP_CONFIG_FILE).catch(() => null);
  if (committed === null || repositoryKey(parseGroupConfig(committed)) !== repositoryKey(parseGroupConfig(text))) {
    throw new InputError(`The pull request was made with other repository settings than ${GROUP_CONFIG_FILE} in this checkout has, and the ones here are not committed. Put your change aside first.`);
  }
  return wanted;
}

/**
 * Loads the run that the open Export pull request was published from, ready to be steered again (B41). It writes nothing.
 * @param {{cwd: string, gh: import("../lib/gh.mjs").Gh, published: import("./group-repository.mjs").Published}} input The checkout, the group repository on GitHub, and what its default branch holds.
 * @returns {Promise<{progress: RepositoryProgress, configText: string|null, number: number, headSha: string}>} The open record; the group config with the settings that the run used, or null when the checkout's are the same; and the pull request with its head commit.
 * @throws {InputError} When no pull request is open, it holds no run, another export was approved since, or the checkout has other settings that are not committed.
 */
export async function loadRunUnderReview({ cwd, gh, published }) {
  const pr = await findOpenRepositoryPr(gh);
  if (!pr) throw new InputError("No Export pull request is open, so there is none to carry on from. Use start.");
  const { number, headSha } = pr;
  const git = createGit({ cwd });
  const text = await fetchBranch(git, REPOSITORY_EXPORT_BRANCH).then(() => git.show(headSha, REPOSITORY_PROGRESS_FILE))
    .catch(() => { throw new HelperError(`Could not fetch the revision under review, ${headSha}, from the group repository.`); });
  const record = text === null ? null : parseRepositoryProgress(text);
  if (record?.run?.status !== "published") throw new InputError(`Pull request #${number} holds no finished run to carry on from.`);
  if ((record.run.previousExtract ?? null) !== published.tree) throw new InputError(`Another export was approved after pull request #${number} was opened. Close it, and start again from the export that is approved now.`);
  return { progress: reopenRecord(record, published.extract), configText: await settingsFor({ cwd, git, run: record.run }), number, headSha };
}
