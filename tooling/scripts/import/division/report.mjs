// tooling/scripts/import/division/report.mjs
// The division export's stage reports (C11, B49). Every message here is the command's own words.
import { createStageReport } from "../lib/stage-report.mjs";

/** The stage name every division export report carries. */
export const DIVISION_STAGE = "Division export";

/** A failure whose message the command wrote itself, holding no address, folder or projection text, so it is safe to print. */
export class DivisionError extends Error {}

/**
 * A report for a run that stopped before writing anything.
 * @param {string} summary What stopped it, ending in a full stop.
 * @param {{affected?: string[], nextAction?: string}} [details] What is affected, and the owner team's next step.
 * @returns {import("../lib/stage-report.mjs").StageReport} Outcome failed, role owner team.
 */
export function refusalReport(summary, { affected = [], nextAction = "Put right what is named, then run the export again." } = {}) {
  return createStageReport({ stage: DIVISION_STAGE, outcome: "failed", summary, affected, nextAction, role: "owner team" });
}

/**
 * The report for settings that stop the export (B54).
 * @param {string[]} missing From missingDivisionPreconditions.
 * @returns {import("../lib/stage-report.mjs").StageReport} Outcome failed, each setting under affected.
 */
export function preconditionReport(missing) {
  return refusalReport("The settings prevent the export from starting. Nothing was read from the division.", {
    affected: missing, nextAction: "Correct the listed settings in confluence-import.json and run preflight again.",
  });
}
