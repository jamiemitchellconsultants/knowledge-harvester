// tooling/scripts/import/division/reader.mjs
// The projection reader (C25, ADR 0016): the only code that touches a DivisionOntology repository. It clones without a
// working tree or file contents, reads two files at one commit, and removes the clone.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { sourceGitEnv } from "../lib/git-env.mjs";
import { PROJECTION_FILES, parseUsageProjection, sourceEntry } from "./projection.mjs";

/**
 * @typedef {object} ReadProjection What the reader returns from the division.
 * @property {string} commit The full division commit read.
 * @property {string} committedAt Its commit date, ISO 8601 with offset.
 * @property {UsageSource|null} source The named source's entry, or null when the projection does not list it.
 * @property {{from: string, relation: "same"|"forward"|"back"|"sideways"|"missing"}|null} history Where the commit read stands against the pinned one (B57), or null before the first export.
 */

const NO_ACCESS = "Could not read the division repository with your own Git sign-in. Check that you can read it, then run the export again.";

/** Runs git without a shell; resolves with its exit code and its standard output as bytes. */
function runGit(args, env) {
  return new Promise((done, reject) => {
    const child = spawn("git", args, { env, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    const out = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.resume();
    child.on("error", reject);
    child.on("close", (code) => done({ code: code ?? 1, stdout: Buffer.concat(out) }));
  });
}

/**
 * The division's clone address, from the group's origin (plan decision): the same host and form with owner/name replaced, for an origin written as an https, http, ssh or git URL, with its port if it has one, or as user@host:owner/name; for an origin that is a local folder, the folder "<owner>/<name>.git" beside it.
 * @param {{origin: string, repository: string}} input The group's origin URL or folder, and the division as "owner/name".
 * @returns {string} The address to clone.
 */
export function divisionAddress({ origin, repository }) {
  const https = /^((?:https?|ssh|git):\/\/[^/]+\/)[^/]+\/[^/]+?(?:\.git)?\/?$/.exec(origin);
  if (https) return `${https[1]}${repository}.git`;
  const ssh = /^([^@/\s]+@[^:/\s]+:)[^/]+\/[^/]+?(?:\.git)?$/.exec(origin);
  if (ssh) return `${ssh[1]}${repository}.git`;
  return join(dirname(resolve(origin)), ...repository.split("/").slice(0, -1), `${repository.split("/").at(-1)}.git`);
}

/** How commit stands to since in the clone (B57), or null when there is no pin. */
async function historyOf(inClone, since, commit) {
  if (since === null) return null;
  if (since === commit) return { from: since, relation: "same" };
  if ((await inClone("cat-file", "-e", `${since}^{commit}`)).code !== 0) return { from: since, relation: "missing" };
  if ((await inClone("merge-base", "--is-ancestor", since, commit)).code === 0) return { from: since, relation: "forward" };
  if ((await inClone("merge-base", "--is-ancestor", commit, since)).code === 0) return { from: since, relation: "back" };
  return { from: since, relation: "sideways" };
}

/**
 * A commit's date in one fixed form, ISO 8601 with a numeric offset, whatever the Git version: Git 2.45 and later write a UTC `%cI` as `Z` and earlier versions as `+00:00`, so the same division commit would give two DivisionPin texts. The date is built from `%ci`, whose form every Git version shares.
 * @param {string} line Git's `%ci` output for the commit, such as "2026-01-05 11:00:00 +0000".
 * @returns {string} The commit's local date and time with its offset, such as "2026-01-05T11:00:00+00:00".
 * @throws {Error} When the line is not a `%ci` date.
 */
export function commitDate(line) {
  const match = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d)$/.exec(line.trim());
  if (!match) throw new Error(`Not a commit date: ${JSON.stringify(line.trim())}`);
  const [, day, time, hours, minutes] = match;
  return `${day}T${time}${hours}:${minutes}`;
}

/**
 * Reads the projection at a pinned commit through a temporary bare blob-less clone, with the member's own Git sign-in and no prompt (ADR 0016, B10, B11, B15). It resolves ref, or the default branch when ref is null, to a full commit and its date, reads PROJECTION_FILES there with git cat-file, parses them, returns the named source's entry, works out history against since in the same clone (B57), and removes the clone whatever happens.
 * @param {{address: string, ref: string|null, sourceId: string, env: Record<string, string|undefined>, tmp?: string, since?: string|null}} input Where to clone from, what to read, the source to return, the environment, the folder for the clone (default the system's), and the DivisionPin's commit, or null before the first export (default null).
 * @returns {Promise<ReadProjection | {problem: string}>} What was read, with its history, or why nothing was; a problem never holds the address or the folder.
 */
export async function readProjection({ address, ref, sourceId, env, tmp = tmpdir(), since = null }) {
  const folder = mkdtempSync(join(tmp, "division-export-"));
  const clone = join(folder, "division.git");
  const gitEnv = sourceGitEnv(env);
  const inClone = (...args) => runGit(["--git-dir", clone, ...args], gitEnv);
  try {
    if ((await runGit(["clone", "--bare", "--filter=blob:none", "--quiet", address, clone], gitEnv)).code !== 0) return { problem: NO_ACCESS };
    const resolved = await inClone("rev-parse", "--verify", "--quiet", `${ref ?? "HEAD"}^{commit}`);
    if (resolved.code !== 0) return { problem: ref === null ? "The division repository has no default branch." : `The division repository has no commit, branch or tag named ${JSON.stringify(ref)}.` };
    const commit = resolved.stdout.toString("utf8").trim();
    const committedAt = commitDate((await inClone("log", "-1", "--format=%ci", commit)).stdout.toString("utf8"));
    const bytes = [];
    for (const path of PROJECTION_FILES) {
      const shown = await inClone("cat-file", "blob", `${commit}:${path}`);
      if (shown.code !== 0) return { problem: `${path} is not in the division repository at ${commit}.` };
      bytes.push(shown.stdout);
    }
    const parsed = parseUsageProjection({ usageText: bytes[0].toString("utf8"), catalogBytes: bytes[1] });
    if (parsed.problem) return { problem: parsed.problem };
    return { commit, committedAt, source: sourceEntry(parsed.projection, sourceId), history: await historyOf(inClone, since, commit) };
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

/**
 * Where the division is read from in local mode (B9): divisionEvidence.repository as a path, relative to the group checkout.
 * @param {{cwd: string, repository: string}} input The group checkout and the configured repository.
 * @returns {string} The absolute path of the division checkout.
 */
export function localDivisionAddress({ cwd, repository }) {
  return isAbsolute(repository) ? repository : resolve(cwd, repository);
}
