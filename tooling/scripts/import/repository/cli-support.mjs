import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getSystemErrorMap } from "node:util";
import { createStageReport } from "../lib/stage-report.mjs";

/** Invalid input from the caller: exit 1 with the message. */
export class InputError extends Error {}
/** A failure whose message the helper wrote itself: it holds no address, folder, source text or output of git, so it is safe to print. */
export class HelperError extends Error {}

/**
 * Says what failed without repeating text that the helper did not write, which could hold a path, an address or a secret.
 * @param {unknown} error Anything thrown.
 * @returns {string} A HelperError's own message; otherwise the system's description of its error code, or the kind of error.
 */
export function describeFailure(error) {
  if (error instanceof HelperError) return error.message;
  // Error numbers differ between systems; names do not.
  const system = [...getSystemErrorMap().values()].find(([name]) => name === error?.code);
  if (system) return `Could not complete the command: ${system[1]} (${system[0]}).`;
  return `Could not complete the command: unexpected ${error instanceof Error ? error.constructor.name : "failure"}.`;
}

/**
 * Reads options from a command's arguments.
 * @param {string[]} args Arguments after the command.
 * @param {string} cwd The group checkout, which file paths are resolved against.
 * @returns {{option: (name: string) => string|null, required: (name: string) => string, flag: (name: string) => boolean, json: (name: string) => any}} Readers. option returns null when the option is absent; every reader throws InputError when a value is missing or a file is not JSON.
 */
export function readOptions(args, cwd) {
  function option(name) {
    const index = args.indexOf(name);
    if (index < 0) return null;
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw new InputError(`${name} needs a value`);
    return value;
  }
  function required(name) {
    const value = option(name);
    if (value === null) throw new InputError(`${name} is required`);
    return value;
  }
  function json(name) {
    const path = resolve(cwd, required(name));
    try {
      return JSON.parse(readFileSync(path, "utf8").replace(/^\ufeff/, ""));
    } catch {
      throw new InputError(`${name} is not readable JSON`);
    }
  }
  return { option, required, flag: (name) => args.includes(name), json };
}

/** The next action after a stop whose cause the report names. */
const PUT_RIGHT = "Put right what is named above, then run the command again.";
/** The next action after a stop whose cause is not known. */
const CHECK_FIRST = "Run node scripts/repository-export.mjs preflight to check the settings and your access, then run the command again.";

/**
 * The report for a command that stopped (B49): on what the caller gave it, on the state of the run, or because it could not complete.
 * @param {string|null} cause What stopped it, in words that are safe to print, with or without a closing full stop; or null when nothing may be shown.
 * @param {{named?: boolean}} [options] named is true when the cause says what to put right (default), and false when it only describes a failure, such as a system error.
 * @returns {import("../lib/stage-report.mjs").StageReport} Outcome failed, with the owner team's next action: to put right what is named, or otherwise to run preflight.
 */
export function stopReport(cause, { named = true } = {}) {
  const summary = cause === null ? "Could not complete the command." : /[.!?]$/.test(cause) ? cause : `${cause}.`;
  return createStageReport({ stage: "Repository export", outcome: "failed", summary, nextAction: cause !== null && named ? PUT_RIGHT : CHECK_FIRST, role: "owner team" });
}

/**
 * The report for settings that stop the export (B5).
 * @param {string[]} missing From missingRepositoryPreconditions.
 * @returns {import("../lib/stage-report.mjs").StageReport} Outcome failed, each missing setting under affected, next action for the owner team.
 */
export function preconditionReport(missing) {
  return createStageReport({
    stage: "Repository export",
    outcome: "failed",
    summary: "The settings prevent the export from starting. No source files were read.",
    affected: missing,
    nextAction: "Correct the listed settings in confluence-import.json and run preflight again.",
    role: "owner team",
  });
}


/**
 * Reports a successful access check and the settings the owner team should verify.
 * @param {{config: import("../lib/group-config.mjs").GroupConfig}} input The checked group config.
 * @returns {import("../lib/stage-report.mjs").StageReport} The preflight result.
 */
export function preflight({ config }) {
  const { url, revision, paths } = config.repository;
  return createStageReport({
    stage: "Repository export",
    outcome: "succeeded",
    summary: `Your own Git access can read ${url}. Revision to read: ${revision}. Path rules: ${paths.length}. Investigation: ${config.investigationReference}.${config.localMode ? " Local mode is on: publish commits to a local branch, pushes nothing, and gives a result for inspection that is not approved." : ""}`,
  });
}
