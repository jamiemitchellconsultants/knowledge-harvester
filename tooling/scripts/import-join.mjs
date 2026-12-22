#!/usr/bin/env node
// The import-join helper CLI: writes the membership file after the final namespace check, lists the repository
// administrator's actions by route, and reports each division's import status, closing Join when all are current.
import { createGh } from "./import/lib/gh.mjs";
import { createGit } from "./import/lib/git.mjs";
import { loadGroupConfig } from "./import/lib/group-config.mjs";
import { isProgram } from "./import/lib/is-program.mjs";
import { emitStageReport } from "./import/lib/stage-report.mjs";
import { loadPhaseIssues } from "./import/gate/tracking.mjs";
import { checkJoinNamespace, prepareMembership } from "./import/join/membership.mjs";
import { adminActions, readRelationshipNames } from "./import/join/routes.mjs";
import { completeJoin } from "./import/join/status.mjs";

const COMMANDS = ["prepare", "actions", "check", "status"];
const USAGE = `Usage: node scripts/import-join.mjs <command>
Commands: prepare | actions | check | status
`;

/** Reads "owner/name" from the origin remote URL. */
async function ghRepoFromGit(cwd) {
  const url = await createGit({ cwd }).run("remote", "get-url", "origin").catch(() => "");
  const match = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url);
  return match ? match[1] : null;
}

/**
 * CLI used by the import-join skill. Commands:
 * - prepare: runs the final namespace check and writes .division-ontology.json unless a division clashes (B40, B72) or the vocabulary only reuses the source's terms; exit 0 when written, 2 otherwise
 * - actions: prints the repository administrator's action for each division, by route, carrying the relationship names when the group published a graph (B41); exit 0
 * - check: reruns the final namespace check without writing; exit 0 when clear, 2 on a clash or when a catalog cannot be read
 * - status: reads each division's import status and closes the Join sub-issue when every division is current (B43); exit 0 when closed, 2 otherwise. It reads once and never waits (U14).
 * @param {{argv: string[], cwd: string, env: Record<string, string|undefined>, gh?: import("./import/lib/gh.mjs").Gh, stdout?: {write(t: string): unknown}}} options Context; gh is injectable for tests.
 * @returns {Promise<number>} 0 done, 2 not done or an error.
 */
export async function main({ argv, cwd, env, gh, stdout = process.stdout }) {
  const [command] = argv;
  const print = (value) => stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  if (!COMMANDS.includes(command)) {
    stdout.write(USAGE);
    return 2;
  }
  try {
    const config = loadGroupConfig(cwd);
    const repo = gh?.repo ?? env.GITHUB_REPOSITORY ?? (await ghRepoFromGit(cwd));
    if (!repo) throw new Error("cannot tell which GitHub repository this is; set GITHUB_REPOSITORY=owner/name");
    const ghClient = gh ?? createGh({ repo });
    switch (command) {
      case "prepare": {
        const result = await prepareMembership({ cwd, config, repo, gh: ghClient });
        emitStageReport(result.report, { stdout, env });
        return result.written ? 0 : 2;
      }
      case "actions":
        print(adminActions({ repo, divisions: config.divisions, relationshipNames: readRelationshipNames(cwd) }));
        return 0;
      case "check": {
        const result = await checkJoinNamespace({ namespace: config.namespace, divisions: config.divisions, repo, gh: ghClient });
        print(result);
        return result.status === "clear" ? 0 : 2;
      }
      case "status": {
        const joinIssue = (await loadPhaseIssues(ghClient)).Join?.number;
        if (!joinIssue) throw new Error("the Join sub-issue was not found");
        const result = await completeJoin({ gh: ghClient, repo, divisions: config.divisions, joinIssue });
        print(result.statuses);
        emitStageReport(result.report, { stdout, env });
        return result.closed ? 0 : 2;
      }
      default:
        return 2;
    }
  } catch (error) {
    stdout.write(`import-join: ${error.message}\n`);
    return 2;
  }
}

if (isProgram(import.meta.url)) {
  process.exitCode = await main({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env });
}
