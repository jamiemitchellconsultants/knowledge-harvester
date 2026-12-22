// A thin wrapper over git, so callers can read files at revisions and be tested with an injected exec.
import { defaultExec, CommandError } from "./exec.mjs";

/**
 * @typedef {object} Git
 * @property {(...args: string[]) => Promise<string>} run Runs git in the working directory; returns trimmed stdout.
 * @property {(revision: string, path: string) => Promise<string|null>} show The file at a revision, or null when it does not exist there.
 */

/**
 * Creates a git wrapper.
 * @param {{cwd: string, exec?: import("./exec.mjs").Exec}} options Working directory and injectable exec.
 * @returns {Git} The wrapper.
 * @throws {import("./exec.mjs").CommandError} From run when git exits non-zero.
 */
export function createGit({ cwd, exec = defaultExec }) {
  return {
    async run(...args) {
      const result = await exec("git", args, { cwd });
      if (result.code !== 0) throw new CommandError("git", args, result);
      return result.stdout.trim();
    },
    async show(revision, path) {
      const args = ["show", `${revision}:${path}`];
      const result = await exec("git", args, { cwd });
      if (result.code === 0) return result.stdout;
      if (/does not exist|exists on disk, but not in/.test(result.stderr)) return null;
      throw new CommandError("git", args, result);
    },
  };
}
