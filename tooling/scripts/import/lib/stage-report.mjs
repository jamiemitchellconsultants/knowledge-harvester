// The stage report every import stage ends with (C11, B69): what happened, what it produced,
// what is affected or awaited, and the next action with the role that takes it.
import { appendFileSync } from "node:fs";

/** The outcomes a stage can report. */
export const STAGE_OUTCOMES = ["succeeded", "failed", "timed-out", "pending", "waiting", "incomplete"];

/**
 * @typedef {object} StageReport
 * @property {string} stage The stage name, such as "Bootstrap", "Export" or "Vocabulary".
 * @property {string} outcome One of STAGE_OUTCOMES.
 * @property {string} summary One or two sentences on what happened.
 * @property {string[]} outputs Paths, branches or URLs the stage produced.
 * @property {string[]} affected Items affected by a failure.
 * @property {string[]} awaiting What the stage is waiting on.
 * @property {string|null} nextAction The next action, or null when none is needed.
 * @property {string|null} role Who takes the next action: "operator", "owner team", "space admin", "repository administrator" or "division steward".
 */

/**
 * Builds a validated, frozen stage report (B69).
 * @param {Partial<StageReport> & {stage: string, outcome: string, summary: string}} fields The report fields; list fields default to empty arrays, nextAction and role to null.
 * @returns {Readonly<StageReport>} The frozen report.
 * @throws {TypeError} When stage or summary is empty, the outcome is not in STAGE_OUTCOMES, or nextAction is given without a role.
 */
export function createStageReport(fields) {
  const { stage, outcome, summary, outputs = [], affected = [], awaiting = [], nextAction = null, role = null } = fields;
  if (typeof stage !== "string" || !stage.trim()) throw new TypeError("stage report: stage is required");
  if (typeof summary !== "string" || !summary.trim()) throw new TypeError("stage report: summary is required");
  if (!STAGE_OUTCOMES.includes(outcome)) {
    throw new TypeError(`stage report: outcome must be one of ${STAGE_OUTCOMES.join(", ")} (got ${outcome})`);
  }
  if (nextAction !== null && (typeof role !== "string" || !role.trim())) {
    throw new TypeError("stage report: a next action needs the role that takes it");
  }
  return Object.freeze({
    stage,
    outcome,
    summary,
    outputs: Object.freeze([...outputs]),
    affected: Object.freeze([...affected]),
    awaiting: Object.freeze([...awaiting]),
    nextAction,
    role,
  });
}

/**
 * Renders a report as Markdown for a terminal or a GitHub job summary.
 * @param {StageReport} report The report.
 * @returns {string} Markdown ending in a newline.
 */
export function formatStageReport(report) {
  const blocks = [`## ${report.stage}: ${report.outcome}`, report.summary];
  const list = (label, items) => {
    if (items.length) blocks.push([`**${label}:**`, ...items.map((item) => `- ${item}`)].join("\n"));
  };
  list("Outputs", report.outputs);
  list("Affected", report.affected);
  list("Waiting on", report.awaiting);
  if (report.nextAction) blocks.push(`**Next action (${report.role}):** ${report.nextAction}`);
  return blocks.join("\n\n") + "\n";
}

/**
 * Writes the report to stdout and, when GITHUB_STEP_SUMMARY is set, appends it to that file.
 * @param {StageReport} report The report.
 * @param {{stdout?: {write(text: string): unknown}, env?: Record<string, string|undefined>, appendFile?: (path: string, text: string) => void}} [io] Injectable output, for tests.
 * @returns {void}
 */
export function emitStageReport(report, io = {}) {
  const { stdout = process.stdout, env = process.env, appendFile = appendFileSync } = io;
  const text = formatStageReport(report);
  stdout.write(text);
  if (env.GITHUB_STEP_SUMMARY) appendFile(env.GITHUB_STEP_SUMMARY, text);
}
