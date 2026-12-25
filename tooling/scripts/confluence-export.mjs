#!/usr/bin/env node
// The exporter entry point (C4), run by the import-export workflow in the group repository.
// It checks the preconditions before any request (B7), then runs one export into content/ and verifies
// the freeze (B6). Publishing the result is the workflow's next step.
import { ConfigError, loadGroupConfig, missingExportPreconditions } from "./import/lib/group-config.mjs";
import { isProgram } from "./import/lib/is-program.mjs";
import { createStageReport, emitStageReport } from "./import/lib/stage-report.mjs";
import { confluenceBaseUrl, createConfluenceClient } from "./import/export/confluence-client.mjs";
import { runExport } from "./import/export/run-export.mjs";

/**
 * Exporter entry point. It checks the preconditions, then runs the export and emits its stage report.
 * @param {{cwd: string, env: Record<string, string|undefined>, stdout?: {write(t: string): unknown}, fetch?: typeof fetch, sleep?: (ms: number) => Promise<void>, now?: () => Date}} options Injectable process context.
 * @returns {Promise<number>} The exit code: 0 completed; 1 the run failed (a selection gap, a manifest that does not reconcile, a page that changed or could not be read again, or an error the export did not expect, each with a stage report); 2 it could not run (invalid config, a missing precondition or a missing secret), in which case it makes no request. A loopback site with auth "none" needs no secret.
 */
export async function main({ cwd, env, stdout = process.stdout, fetch = globalThis.fetch, sleep, now }) {
  const emit = (fields) => emitStageReport(createStageReport({ stage: "Export", ...fields }), { stdout, env });

  let config;
  try {
    config = loadGroupConfig(cwd);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    emit({
      outcome: "failed",
      summary: "The export cannot start: confluence-import.json is missing or invalid.",
      affected: error.problems,
      nextAction: "Fix confluence-import.json by pull request, then dispatch the export again",
      role: "owner team",
    });
    return 2;
  }

  const missing = missingExportPreconditions(config);
  if (missing.length) {
    emit({
      outcome: "failed",
      summary: `The export cannot start: ${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} empty in confluence-import.json.`,
      affected: missing,
      nextAction: "Record the missing values in confluence-import.json by pull request, then dispatch the export again",
      role: "owner team",
    });
    return 2;
  }

  const { auth } = config.confluence;
  const required = auth === "none" ? [] : auth === "basic" ? ["CONFLUENCE_EMAIL", "CONFLUENCE_TOKEN"] : ["CONFLUENCE_TOKEN"];
  const missingSecrets = required.filter((name) => !env[name]);
  if (missingSecrets.length) {
    emit({
      outcome: "failed",
      summary: `The export cannot start: the Actions secret${missingSecrets.length > 1 ? "s" : ""} ${missingSecrets.join(" and ")} ${missingSecrets.length > 1 ? "are" : "is"} not set.`,
      affected: missingSecrets,
      nextAction: "Ask a repository administrator to add the missing secrets, then dispatch the export again",
      role: "repository administrator",
    });
    return 2;
  }

  const client = createConfluenceClient({
    baseUrl: confluenceBaseUrl(config.confluence),
    token: auth === "none" ? null : env.CONFLUENCE_TOKEN,
    email: auth === "basic" ? env.CONFLUENCE_EMAIL : null,
    fetch,
    ...(sleep ? { sleep } : {}),
  });

  let result;
  try {
    result = await runExport({ cwd, config, client, ...(now ? { now } : {}) });
  } catch (error) {
    emit({
      outcome: "failed",
      summary: `The export stopped before it finished, so nothing will be published: ${error.message}`,
      nextAction: "Dispatch the export again; if it stops the same way, report it to the tooling maintainers with this run's log",
      role: "operator",
    });
    return 1;
  }
  emitStageReport(result.report, { stdout, env });
  return result.status === "completed" ? 0 : 1;
}

if (isProgram(import.meta.url)) {
  process.exitCode = await main({ cwd: process.cwd(), env: process.env });
}
