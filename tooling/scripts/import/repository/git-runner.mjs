import { spawn, spawnSync } from "node:child_process";
import { HelperError } from "./cli-support.mjs";
import { sourceGitEnv } from "../lib/git-env.mjs";

export { sourceGitEnv };

const REASONS = [
  [/no space left on device|disk quota exceeded/i, "the disk is full"],
  [/host key verification failed/i, "the host's SSH key is not trusted on this machine"],
  [/could not resolve host|connection (?:timed out|refused|reset|closed)|operation timed out|network is unreachable|early EOF|unexpected disconnect/i, "the connection to the source failed"],
  [/dubious ownership/i, "Git does not trust the owner of the source's folder (safe.directory)"],
  [/permission denied|access denied|authentication failed|could not read (?:username|password)/i, "permission was denied"],
  [/not found|does not exist|does not appear to be a git repository/i, "there is no repository at the address, or your access does not show it"],
];

// Only these fixed texts leave the runner: git's own output can hold the address, the folder or private data.
function reasonFor(stderr, code) {
  return REASONS.find(([pattern]) => pattern.test(stderr))?.[1] ?? `Git ended with exit code ${code}`;
}

function firstLine(stderr, url) {
  const line = stderr.trim().split(/\r?\n/, 1)[0];
  const detail = url ? line.replaceAll(url, "the source repository") : line;
  // Remote and credential-helper diagnostics may contain private data.
  if (/^remote:|password|token|credential|https?:\/\/[^/\s]*@/i.test(detail)) return "Git could not complete the request.";
  return detail;
}

const running = new Set();

// Git runs in its own process group, so the terminal's Ctrl+C and an agent's timeout reach only the helper.
// Pass the signal on, or an interrupted clone would go on copying the source with nobody to remove it (B27).
function interrupt(signal) {
  for (const child of running) {
    try {
      process.kill(-child.pid, signal);
    } catch {
      // It has already ended.
    }
  }
  stopListening();
  process.kill(process.pid, signal);
}

function stopListening() {
  for (const name of SIGNALS) process.off(name, interrupt);
}

const SIGNALS = process.platform === "win32" ? [] : ["SIGINT", "SIGTERM", "SIGHUP"];

// Listen before git starts: a signal that came between the two would end the helper and leave git behind.
function startTracked(start) {
  if (!running.size) for (const name of SIGNALS) process.on(name, interrupt);
  const child = start();
  const release = () => {
    running.delete(child);
    if (!running.size) stopListening();
  };
  if (child.pid) {
    running.add(child);
    child.once("close", release);
  } else release();
  return child;
}

/**
 * @typedef {(args: string[], options?: {cwd?: string, input?: string|Buffer, allowFailure?: boolean}) => Promise<{stdout: Buffer, stderr: string, code: number}>} SourceGit
 * Runs git against a source with raw output. It rejects on a non-zero exit unless allowFailure is set; the error's reason property is then a fixed text that is safe to print. It rejects with a HelperError when git cannot run at all.
 */
/**
 * Creates the runner. A signal that ends the helper also ends the git commands it is running. An error message names the git command and the first line of stderr, with the source's address replaced by "the source repository".
 * @param {{env: Record<string, string|undefined>, url: string}} options The environment and the address to hide.
 * @returns {SourceGit} The runner.
 */
export function createSourceGit({ env, url }) {
  const environments = new Map();
  return (args, { cwd, input, allowFailure = false } = {}) => new Promise((resolve, reject) => {
    if (!environments.has(cwd)) {
      // Check presence only. Git resolves includes and precedence and keeps the command private.
      const configured = !env.GIT_SSH_COMMAND && !env.GIT_SSH && spawnSync(
        "git", ["config", "--name-only", "--get-regexp", "^core\\.sshcommand$"],
        { cwd, env: sourceGitEnv(env, true), stdio: "ignore", windowsHide: true },
      ).status === 0;
      environments.set(cwd, sourceGitEnv(env, configured));
    }
    // Keep custom SSH programs away from the controlling terminal as well as askpass.
    const child = startTracked(() => spawn("git", args, {
      cwd, shell: false, env: environments.get(cwd), detached: process.platform !== "win32", windowsHide: true,
    }));
    const chunks = [];
    let stderr = "";
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => reject(new HelperError(`Git could not run (${error.code}). Check that Git is installed and on the PATH.`)));
    child.stdin.on("error", (error) => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.on("close", (status) => {
      const code = status ?? 1;
      const detail = firstLine(stderr, url);
      if (code !== 0 && !allowFailure) {
        reject(Object.assign(new Error(`git ${args[0]} failed (exit ${code}): ${detail}`), { reason: reasonFor(stderr, code) }));
        return;
      }
      resolve({ stdout: Buffer.concat(chunks), stderr: detail, code });
    });
    child.stdin.end(input);
  });
}
