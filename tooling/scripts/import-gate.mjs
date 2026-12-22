#!/usr/bin/env node
// The ImportGate entry point (C9), run by the import-gate workflow from the pull request's base commit.
import { appendFileSync } from "node:fs";
import { createGh } from "./import/lib/gh.mjs";
import { createGit } from "./import/lib/git.mjs";
import { isProgram } from "./import/lib/is-program.mjs";
import { runGate } from "./import/gate/run-gate.mjs";

/**
 * CLI: `node scripts/import-gate.mjs --pr <n>`. It reads GITHUB_REPOSITORY, GITHUB_SERVER_URL, BASE_SHA and HEAD_SHA (falling back to refs/remotes/pr/head), runs the gate in cwd, prints the summary and appends it to GITHUB_STEP_SUMMARY.
 * @param {{argv: string[], env: Record<string, string|undefined>, cwd: string, gh?: import("./import/lib/gh.mjs").Gh, git?: import("./import/lib/git.mjs").Git, stdout?: {write(t: string): unknown}, appendFile?: (p: string, t: string) => void}} options Context.
 * @returns {Promise<number>} 0 passed, 1 failed, 2 could not run.
 */
export async function main({ argv, env, cwd, gh, git, stdout = process.stdout, appendFile = appendFileSync }) {
  const fail = (message) => {
    stdout.write(`## Import gate: could not run\n\n${message}\n`);
    return 2;
  };
  const index = argv.indexOf("--pr");
  const prNumber = index === -1 ? NaN : Number(argv[index + 1]);
  if (!Number.isInteger(prNumber) || prNumber <= 0) return fail("Usage: node scripts/import-gate.mjs --pr <number>");
  if (!env.GITHUB_REPOSITORY) return fail("GITHUB_REPOSITORY is not set; run the gate from the import-gate workflow.");

  const gitClient = git ?? createGit({ cwd });
  try {
    const baseSha = env.BASE_SHA || (await gitClient.run("rev-parse", "HEAD"));
    const headSha = env.HEAD_SHA || (await gitClient.run("rev-parse", "refs/remotes/pr/head"));
    const result = await runGate({
      prNumber,
      gh: gh ?? createGh({ repo: env.GITHUB_REPOSITORY }),
      git: gitClient,
      cwd,
      baseSha,
      headSha,
      repoUrl: `${env.GITHUB_SERVER_URL || "https://github.com"}/${env.GITHUB_REPOSITORY}`,
    });
    stdout.write(result.summary);
    if (env.GITHUB_STEP_SUMMARY) appendFile(env.GITHUB_STEP_SUMMARY, result.summary);
    return result.problems.length ? 1 : 0;
  } catch (error) {
    return fail(`The gate could not read what it needs: ${error.message}`);
  }
}

if (isProgram(import.meta.url)) {
  process.exitCode = await main({ argv: process.argv.slice(2), env: process.env, cwd: process.cwd() });
}
