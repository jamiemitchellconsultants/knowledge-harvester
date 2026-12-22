#!/usr/bin/env node
// tooling/scripts/division-export.mjs
// The division evidence export (C24, ADR 0016). It owns every rule of a run and writes nothing when anything fails.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { scanText } from "./import/lib/content-scanner.mjs";
import { ReviewError, loadReview } from "./import/lib/division-review.mjs";
import { createGh } from "./import/lib/gh.mjs";
import { createGit } from "./import/lib/git.mjs";
import { ConfigError, divisionWarnings, loadGroupConfig, missingDivisionPreconditions } from "./import/lib/group-config.mjs";
import { isProgram } from "./import/lib/is-program.mjs";
import { createStageReport, formatStageReport } from "./import/lib/stage-report.mjs";
import { DIVISION_STAGE, DivisionError, preconditionReport, refusalReport } from "./import/division/report.mjs";
import { compareVisibility, readersDecision } from "./import/division/visibility.mjs";
import { exportDivision, VISIBILITY_SKIPPED } from "./import/division/publish.mjs";
import { localDivisionAddress } from "./import/division/reader.mjs";
import { displayField } from "./import/lib/safe-text.mjs";

const COMMANDS = ["preflight", "export", "correct", "confirm", "exclude", "include"];
const USAGE = "Usage: node scripts/division-export.mjs <command> [options]\nCommands: preflight, export, correct --fact <id> --reason <why>, confirm --fact <id> --record <link>, exclude --path <path> --reason <why>, include --path <path>\n";

/** The group repository on GitHub, named by the environment or by the checkout's remote. */
async function githubFor({ cwd, env }) {
  const origin = await createGit({ cwd }).run("remote", "get-url", "origin").catch(() => "");
  const repo = env.GITHUB_REPOSITORY || /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(origin)?.[1];
  if (!repo) throw new DivisionError("Cannot tell which GitHub repository this is. Set GITHUB_REPOSITORY to owner/name.");
  return createGh({ repo });
}

/** What preflight found: the settings are complete, both repositories can be read, and what the export will check. */
function preflightReport({ config, visibility, readers }) {
  const notes = [...divisionWarnings(config), ...readers.warnings];
  if (readers.needsSource) {
    notes.push(`The group repository is ${visibility.group} and the division repository ${config.divisionEvidence.repository} is ${visibility.division}. The export will go on only if the source repository is at least as visible as the group, or if you record the source owner's agreement with --readers-approved <reference>.`);
  }
  return createStageReport({
    stage: DIVISION_STAGE, outcome: "succeeded",
    summary: [`The settings are complete, and the division repository ${config.divisionEvidence.repository} can be read on GitHub.`, ...notes].join(" "),
    nextAction: "Run node scripts/division-export.mjs export, optionally with --commit <branch, tag or commit>", role: "owner team",
  });
}

/**
 * The config with the repository and source id the member named for this run (B56). Nothing is written: the Export pull request carries the change.
 * @param {import("./import/lib/group-config.mjs").GroupConfig} config The config on disk.
 * @param {{repository: string|null, sourceId: string|null}} move The values of --repository and --source-id, or null.
 * @returns {import("./import/lib/group-config.mjs").GroupConfig} The config for the run.
 */
function movedConfig(config, { repository, sourceId }) {
  if (repository === null && sourceId === null) return config;
  return { ...config, divisionEvidence: { ...config.divisionEvidence, ...(repository === null ? {} : { repository }), ...(sourceId === null ? {} : { sourceId }) } };
}

/** The value of an option, or null; a missing value is refused. */
function optionOf(args, name) {
  const index = args.indexOf(name);
  if (index < 0) return null;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new DivisionError(`${name} needs a value.`);
  return value;
}

/** The review change a subcommand asks for, or null for export (B60, B61, B62). */
function changeOf(command, args) {
  if (command === "correct") return { kind: "correct", factId: optionOf(args, "--fact") ?? "", reason: optionOf(args, "--reason") ?? "" };
  if (command === "confirm") return { kind: "confirm", factId: optionOf(args, "--fact") ?? "", record: optionOf(args, "--record") ?? "" };
  if (command === "exclude") return { kind: "exclude", path: optionOf(args, "--path") ?? "", reason: optionOf(args, "--reason") ?? "" };
  if (command === "include") return { kind: "include", path: optionOf(args, "--path") ?? "" };
  return null;
}

/**
 * Runs the division export's command line (C24).
 * @param {{argv: string[], cwd: string, env: Record<string, string|undefined>, gh?: object, stdout?: {write(text: string): unknown}}} options Context; gh and stdout are injectable for tests.
 * @returns {Promise<number>} 0 done, 1 refused, 2 could not run.
 */
export async function main({ argv, cwd, env, gh, stdout }) {
  stdout ??= process.stdout;
  const [command, ...args] = argv;
  if (!COMMANDS.includes(command)) {
    stdout.write(USAGE);
    return 2;
  }
  const write = (text) => {
    if (scanText(text).length) throw new DivisionError("A secret was suspected in the output. Nothing was shown.");
    stdout.write(text);
  };
  const report = (result) => {
    write(formatStageReport(result));
    return result.outcome === "succeeded" ? 0 : 1;
  };
  try {
    const config = movedConfig(loadGroupConfig(cwd), { repository: optionOf(args, "--repository"), sourceId: optionOf(args, "--source-id") });
    const missing = missingDivisionPreconditions(config);
    if (missing.length) return report(preconditionReport(missing));
    if (config.localMode) {
      const address = localDivisionAddress({ cwd, repository: config.divisionEvidence.repository });
      if (!existsSync(join(address, ".git")) && !existsSync(join(address, "HEAD"))) {
        return report(refusalReport(`The division checkout ${displayField(address)} is not a Git repository on this machine, so nothing was read.`));
      }
      if (command === "preflight") {
        return report(createStageReport({
          stage: DIVISION_STAGE, outcome: "succeeded", summary: [`The settings are complete, and the division checkout ${displayField(address)} is there.`, VISIBILITY_SKIPPED, ...divisionWarnings(config)].join(" "),
          nextAction: "Run node scripts/division-export.mjs export, optionally with --commit <branch, tag or commit>", role: "owner team",
        }));
      }
      const change = changeOf(command, args);
      return report(await exportDivision({ cwd, env, gh: null, config, visibility: null, change, local: true, ref: optionOf(args, "--commit"), readersApproved: null, replace: null }));
    }
    // Only preflight reads the checkout's own record; an export reads the default branch's, or the open pull request's.
    const approval = command === "preflight" ? loadReview(cwd).readersApproval : null;
    gh ??= await githubFor({ cwd, env });
    const visibility = await compareVisibility({ gh, division: config.divisionEvidence.repository });
    if (visibility.refused) return report(refusalReport(visibility.refused));
    const readers = readersDecision({ ...visibility, divisionName: config.divisionEvidence.repository, source: null, approval });
    if (command === "preflight") return report(preflightReport({ config, visibility, readers }));
    const change = changeOf(command, args);
    return report(await exportDivision({
      cwd, env, gh, config, visibility, change,
      ref: optionOf(args, "--commit"),
      readersApproved: optionOf(args, "--readers-approved"), replace: optionOf(args, "--replace"),
    }));
  } catch (error) {
    if (error instanceof ConfigError) return report(preconditionReport(error.problems.map((problem) => (scanText(problem).length ? "Unsafe configuration value." : problem))));
    if (error instanceof ReviewError) return report(refusalReport(`The review record cannot be read, so nothing was read from the division: ${error.problems.join("; ")}.`));
    stdout.write(`division-export: ${error instanceof DivisionError ? error.message : "Could not complete the command."}\n`);
    return 2;
  }
}

if (isProgram(import.meta.url)) {
  process.exitCode = await main({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env });
}
