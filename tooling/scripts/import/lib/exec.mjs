// Runs external commands (gh, git, node) without a shell and collects their output.
import { spawn } from "node:child_process";

/** @typedef {{stdout: string, stderr: string, code: number}} ExecResult */
/** @typedef {(command: string, args: string[], options?: {input?: string, cwd?: string}) => Promise<ExecResult>} Exec */

/**
 * Runs a command without a shell and collects its output; never rejects on a non-zero exit.
 * @type {Exec}
 */
export async function defaultExec(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, shell: false, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ stdout, stderr, code: code ?? 1 }));
    if (options.input !== undefined) child.stdin.end(options.input);
    else child.stdin.end();
  });
}

/** Raised when a command exits non-zero. The message never includes environment values. */
export class CommandError extends Error {
  /**
   * @param {string} command The program.
   * @param {string[]} args Its arguments.
   * @param {ExecResult} result The failed result.
   */
  constructor(command, args, result) {
    const firstLine = (result.stderr || "").trim().split("\n")[0];
    super(`${command} ${args.slice(0, 4).join(" ")} failed (exit ${result.code}): ${firstLine}`);
    this.name = "CommandError";
    this.command = command;
    this.args = args;
    this.code = result.code;
    this.stderr = result.stderr;
  }
}
