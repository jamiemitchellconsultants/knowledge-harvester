// The member's checkout of the group repository: what is published there, and how it is left as it was.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { extractAtRevision, loadExtract } from "../lib/extract-store.mjs";
import { createGit } from "../lib/git.mjs";
import { EXTRACT_FOLDER } from "../lib/repository-manifest.mjs";
import { HelperError } from "./cli-support.mjs";
import { REPOSITORY_PROGRESS_FILE, emptyRepositoryProgress, loadRepositoryProgress, saveRepositoryProgress } from "./progress.mjs";

/** @typedef {import("../lib/git.mjs").Git} Git A wrapper on the group checkout. */

/** @typedef {{extract: import("../lib/extract-store.mjs").ExtractData|null, tree: string|null}} Published What the group's default branch holds: the approved extract, or null, and Git's id for its folder. */

/**
 * Fetches a branch of the group repository as origin/<branch>.
 * @param {Git} git The wrapper.
 * @param {string} branch The branch.
 * @returns {Promise<void>}
 */
export async function fetchBranch(git, branch) {
  await git.run("fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`);
}

/**
 * What a revision of the group repository holds.
 * @param {Git} git The wrapper.
 * @param {string} revision A commit or ref.
 * @returns {Promise<Published>} The published work.
 * @throws {HelperError} When the extract there is not one that the export wrote.
 */
export async function publishedAt(git, revision) {
  const files = extractAtRevision(git, revision);
  if (!(await files.list()).length) return { extract: null, tree: null };
  const extract = await loadExtract(files).catch((error) => { throw new HelperError(`The approved export cannot be read. ${error.message}`); });
  return { extract, tree: await git.run("rev-parse", `${revision}:${EXTRACT_FOLDER}`) };
}

/** The branch a repository Export pull request is opened from, and the one that local mode commits to. */
export const REPOSITORY_EXPORT_BRANCH = "import/repository-export";

/**
 * Whether the checkout is on REPOSITORY_EXPORT_BRANCH.
 * @param {Git} git The wrapper.
 * @returns {Promise<boolean>} True when it is.
 */
export async function onExportBranch(git) {
  return (await git.run("symbolic-ref", "--quiet", "--short", "HEAD").catch(() => "")) === REPOSITORY_EXPORT_BRANCH;
}

/**
 * Why the local branch cannot take an export in local mode, by the rule that the Vocabulary branch follows: it holds an export that HEAD does not contain, which would be lost (B11).
 * @param {Git} git The wrapper.
 * @returns {Promise<{reason: string, nextAction: string}|null>} The reason and what to do, or null when the branch does not exist, is checked out or is contained in HEAD.
 */
export async function localBranchProblem(git) {
  const holds = (...args) => git.run(...args).then(() => true, () => false);
  if (!await holds("rev-parse", "--verify", "--quiet", `refs/heads/${REPOSITORY_EXPORT_BRANCH}`)) return null;
  if (await onExportBranch(git) || await holds("merge-base", "--is-ancestor", `refs/heads/${REPOSITORY_EXPORT_BRANCH}`, "HEAD")) return null;
  return {
    reason: `The local branch ${REPOSITORY_EXPORT_BRANCH} holds an earlier export that this branch does not contain, so publishing from here would lose it.`,
    nextAction: `Run git checkout ${REPOSITORY_EXPORT_BRANCH} and work there, or merge it into this branch first. Delete it only when the team no longer wants that export`,
  };
}

/**
 * The group repository's default branch as the remote names it now. Git does not move a clone's origin/HEAD when the default branch is renamed, so the remote is asked first.
 * @param {Git} git The wrapper.
 * @returns {Promise<string>} The branch name: the remote's, or, when the remote cannot be asked, the one the clone last knew (main when it knows none).
 */
export async function remoteDefaultBranch(git) {
  const listed = await git.run("ls-remote", "--symref", "origin", "HEAD").catch(() => "");
  const named = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(listed);
  if (named) return named[1];
  const known = await git.run("symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD").catch(() => "origin/main");
  return known.slice("origin/".length);
}

/**
 * What the group's default branch holds, where the default branch is the one remoteDefaultBranch gives. It fetches the branch first, and goes by the last known one when it cannot; publishing checks again. In local mode it is what HEAD holds, and no remote is asked.
 * @param {string} cwd The group checkout. A folder that is no checkout, or has no remote, has nothing published.
 * @param {{local?: boolean}} [options] local is true in local mode (default false).
 * @returns {Promise<Published>} The published work.
 * @throws {HelperError} When the extract there is not one that the export wrote.
 */
export async function readPublished(cwd, { local = false } = {}) {
  const git = createGit({ cwd });
  if (local) {
    const current = await git.run("rev-parse", "--verify", "--quiet", "HEAD^{commit}").catch(() => null);
    return current ? publishedAt(git, current) : { extract: null, tree: null };
  }
  const branch = await remoteDefaultBranch(git), head = `origin/${branch}`;
  await fetchBranch(git, branch).catch(() => {});
  const commit = await git.run("rev-parse", "--verify", "--quiet", `${head}^{commit}`).catch(() => null);
  return commit ? publishedAt(git, commit) : { extract: null, tree: null };
}

/**
 * Puts a file back to what the checkout's HEAD holds, or removes it when HEAD does not hold it, so that a later pull meets no local change.
 * @param {string} cwd The group checkout.
 * @param {string} path The file, relative to it.
 * @returns {Promise<void>}
 */
export async function restoreFromHead(cwd, path) {
  const git = createGit({ cwd });
  const tracked = await git.run("cat-file", "-e", `HEAD:${path}`).then(() => true, () => false);
  if (tracked) {
    await git.run("checkout", "--quiet", "HEAD", "--", path).catch(() => { throw new HelperError(`Could not restore ${path} in this checkout.`); });
    return;
  }
  await git.run("rm", "--quiet", "--cached", "--ignore-unmatch", "--", path).catch(() => {});
  rmSync(join(cwd, path), { force: true });
}

/**
 * Discards the unfinished run. The record goes back to the committed one, which is of a published run, or is removed when none is committed.
 * @param {string} cwd The group checkout.
 * @returns {Promise<void>}
 */
export async function discardRun(cwd) {
  await restoreFromHead(cwd, REPOSITORY_PROGRESS_FILE);
  let open;
  try {
    open = loadRepositoryProgress(cwd).run?.status === "open";
  } catch {
    open = true;
  }
  if (open) saveRepositoryProgress(cwd, emptyRepositoryProgress());
}
