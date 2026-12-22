import { isAbsolute, resolve } from "node:path";
import { createStageReport } from "../lib/stage-report.mjs";

/** @typedef {import("./git-runner.mjs").SourceGit} SourceGit The non-interactive Git runner. */

/**
 * Asks the source for its branches and tags with the member's own access, and nothing else (B24).
 * @param {{git: SourceGit, url: string, cwd: string}} input The runner, the address and the group checkout, which a relative path is resolved against.
 * @returns {Promise<{ok: true} | {ok: false, detail: string}>} Whether it can be read, and git's first line when not.
 */
export async function checkAccess({ git, url, cwd }) {
  const address = sourceAddress(url, cwd);
  // Remote transports must see the group checkout's Git configuration.
  const { code, stderr } = await git(["ls-remote", "--heads", "--tags", "--", address], {
    cwd: isAbsolute(address) ? undefined : cwd, allowFailure: true,
  });
  if (code === 0) return { ok: true };
  const detail = stderr.split(/\r?\n/, 1)[0].replaceAll(address, "the source repository");
  return { ok: false, detail };
}

/**
 * The address to give git: a relative path resolved against the group checkout, anything else unchanged.
 * @param {string} url The configured address.
 * @param {string} cwd The group checkout.
 * @returns {string} The address.
 */
export function sourceAddress(url, cwd) {
  if (isAbsolute(url) || /^[^/\\:]+:/.test(url)) return url;
  return resolve(cwd, url);
}

/**
 * The stage report for a source the member cannot read (B24). It asks for no token and offers no other way in.
 * @param {{url: string, detail: string}} input The address and git's reason.
 * @returns {import("../lib/stage-report.mjs").StageReport} Stage "Repository export", outcome failed, next action for the role "source repository owners".
 */
export function noAccessReport({ url, detail }) {
  return createStageReport({
    stage: "Repository export",
    outcome: "failed",
    summary: `Your own Git access cannot read ${url}.`,
    affected: detail ? [detail] : [],
    nextAction: "Ask the source repository owners for read access.",
    role: "source repository owners",
  });
}
