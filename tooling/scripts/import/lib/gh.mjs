// A thin wrapper over the gh CLI, so every caller can be tested with an injected exec.
import { defaultExec, CommandError } from "./exec.mjs";

/**
 * @typedef {object} Gh
 * @property {string} repo "owner/name".
 * @property {(suffix?: string) => string} repoPath Returns "repos/<repo><suffix>".
 * @property {(path: string, options?: {method?: string, body?: unknown, paginate?: boolean}) => Promise<any>} api Calls `gh api`; returns parsed JSON, null for an empty body, and a flat array when paginate is true.
 * @property {(args: string[], options?: {input?: string}) => Promise<string>} run Runs any gh command and returns stdout.
 */

/**
 * Creates a gh wrapper for one repository.
 * @param {{repo: string, exec?: import("./exec.mjs").Exec}} options The repository and an injectable exec.
 * @returns {Gh} The wrapper.
 * @throws {import("./exec.mjs").CommandError} From api and run when gh exits non-zero.
 */
export function createGh({ repo, exec = defaultExec }) {
  const run = async (args, options = {}) => {
    const result = await exec("gh", args, options);
    if (result.code !== 0) throw new CommandError("gh", args, result);
    return result.stdout;
  };
  return {
    repo,
    repoPath: (suffix = "") => `repos/${repo}${suffix}`,
    run,
    async api(path, { method = "GET", body, paginate = false } = {}) {
      const args = ["api", "-X", method, path];
      if (paginate) args.push("--paginate", "--slurp");
      const options = {};
      if (body !== undefined) {
        args.push("--input", "-");
        options.input = JSON.stringify(body);
      }
      const stdout = await run(args, options);
      if (!stdout.trim()) return null;
      const parsed = JSON.parse(stdout);
      return paginate && Array.isArray(parsed) ? parsed.flat(1) : parsed;
    },
  };
}

/**
 * Whether an error is a gh API 404.
 * @param {unknown} error A caught error.
 * @returns {boolean} True when the error is a CommandError whose stderr contains "HTTP 404".
 */
export function isNotFound(error) {
  return error instanceof CommandError && String(error.stderr).includes("HTTP 404");
}
