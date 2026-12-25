// Readiness check: reads only and reports what is still missing, with its recovery step (B63).
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createStageReport } from "../../tooling/scripts/import/lib/stage-report.mjs";
import { GROUP_CONFIG_FILE, parseGroupConfig } from "../../tooling/scripts/import/lib/group-config.mjs";
import { PHASES, deliveredPhases, parseToolingManifest, TOOLING_MANIFEST_FILE } from "../../tooling/scripts/import/lib/tooling-manifest.mjs";
import { findTrackingIssues, hasPhaseIssue } from "./issues.mjs";
import { readProtection } from "./protection.mjs";
import { IMPORT_LABELS, IMPORT_GATE_CHECK } from "./settings.mjs";
import { requiredSecrets } from "./preflight.mjs";
import { bootstrapCommand } from "./tool-root.mjs";

/**
 * @typedef {object} MissingItem
 * @property {string} item What is missing.
 * @property {string} recovery The documented step that fixes it.
 */

const MANIFEST_RECOVERY = "Restore it from Git history by pull request (runbook: Bootstrap recovery)";
const PR_RECOVERY = "Restore it by pull request as the runbook's Bootstrap recovery section shows";

/**
 * Checks the installed files in a checkout of the group repository.
 * @param {string} dir The checkout.
 * @returns {{missing: MissingItem[], tooling: import("../../tooling/scripts/import/lib/tooling-manifest.mjs").ToolingManifest|null, ownerTeam: string|null, exportSource?: string}} Missing items, manifest, owner team and source choice.
 */
function checkFiles(dir) {
  const missing = [];
  let tooling = null;
  try {
    tooling = parseToolingManifest(readFileSync(join(dir, TOOLING_MANIFEST_FILE), "utf8"));
  } catch {
    missing.push({ item: TOOLING_MANIFEST_FILE, recovery: MANIFEST_RECOVERY });
  }
  const upgradeRecovery = `Run: ${bootstrapCommand(`upgrade --checkout "${resolve(dir)}"`)} (runbook: Bootstrap recovery)`;
  for (const path of Object.keys(tooling?.files ?? {})) {
    if (!existsSync(join(dir, path))) missing.push({ item: `tooling file ${path}`, recovery: upgradeRecovery });
  }

  let ownerTeam = null;
  let exportSource;
  try {
    ({ ownerTeam, exportSource } = parseGroupConfig(readFileSync(join(dir, GROUP_CONFIG_FILE), "utf8")));
  } catch {
    missing.push({ item: `a valid ${GROUP_CONFIG_FILE}`, recovery: PR_RECOVERY });
  }

  const owners = existsSync(join(dir, ".github/CODEOWNERS"))
    ? readFileSync(join(dir, ".github/CODEOWNERS"), "utf8").split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("#"))
    : [];
  if (!ownerTeam || owners.length !== 1 || owners[0] !== `* @${ownerTeam}`) {
    missing.push({ item: "CODEOWNERS naming only the owner team", recovery: PR_RECOVERY });
  }

  let ignorePaths = [];
  try {
    ignorePaths = JSON.parse(readFileSync(join(dir, "ontology.config.json"), "utf8")).ignorePaths ?? [];
  } catch {
    ignorePaths = [];
  }
  if (!ignorePaths.includes("content/**")) missing.push({ item: "content/** in ontology.config.json ignorePaths", recovery: PR_RECOVERY });
  return { missing, tooling, ownerTeam, exportSource };
}

/**
 * Checks readiness, reading only (B63, B83). On top of the settings and secrets checks, when checkoutDir is given it also checks:
 * - import/tooling.json and every file it lists;
 * - a parsable confluence-import.json;
 * - CODEOWNERS naming only the owner team;
 * - content/** in ignorePaths;
 * - the tracking issue and the phase sub-issues that the issues command creates for the group (B52).
 * Branch protection that GitHub will not show is one missing item, with GitHub's reason, and the other checks still run.
 * The report summary always ends "Phases available: <delivered>. Deferred: <deferred or none>.". Without checkoutDir the scope is not read, and the summary ends "Phases available: not checked (no --checkout given)."
 * The owner team's write access is checked when ownerTeam is given or read from the checkout's config.
 * @param {{gh: object, defaultBranch: string, auth: string, exportSource?: "confluence"|"repository"|"both", checkoutDir?: string, ownerTeam?: string}} options As before, with the ExportSource (default "confluence"); a checkout's own config wins over it.
 * @returns {Promise<{complete: boolean, missing: MissingItem[], phasesAvailable: string[], report: import("../../tooling/scripts/import/lib/stage-report.mjs").StageReport}>} The result.
 */
export async function checkReadiness({ gh, defaultBranch, auth, exportSource = "confluence", checkoutDir, ownerTeam }) {
  const settingsRecovery = `Run: ${bootstrapCommand(`settings --repo ${gh.repo} --inputs "<inputs file>"`)} (runbook: Bootstrap recovery)`;
  const missing = [];

  const labels = new Set((await gh.api(gh.repoPath("/labels"), { paginate: true })).map((label) => label.name));
  for (const label of IMPORT_LABELS) {
    if (!labels.has(label.name)) missing.push({ item: `label ${label.name}`, recovery: settingsRecovery });
  }

  const repository = await gh.api(gh.repoPath(""));
  if (repository?.allow_rebase_merge !== false) missing.push({ item: "rebase merges disallowed", recovery: settingsRecovery });

  const { protection, refusal, remedy } = await readProtection(gh, defaultBranch);
  const protectionItem = `branch protection with ${IMPORT_GATE_CHECK} and code-owner review on ${defaultBranch}`;
  const reviews = protection?.required_pull_request_reviews;
  const contexts = protection?.required_status_checks?.contexts ?? [];
  if (refusal) {
    missing.push({ item: `${protectionItem} (cannot be read: ${refusal})`, recovery: `${remedy} Then run${settingsRecovery.slice("Run".length)}` });
  } else if (!protection || !contexts.includes(IMPORT_GATE_CHECK) || reviews?.require_code_owner_reviews !== true || (reviews?.required_approving_review_count ?? 0) < 1) {
    missing.push({ item: protectionItem, recovery: settingsRecovery });
  } else if (reviews.dismiss_stale_reviews !== true) {
    missing.push({ item: `stale approvals dismissed on ${defaultBranch}`, recovery: settingsRecovery });
  }

  const files = checkoutDir ? checkFiles(checkoutDir) : null;
  const required = requiredSecrets({ exportSource: files?.exportSource ?? exportSource, confluence: { auth } });
  const listing = required.length ? await gh.api(gh.repoPath("/actions/secrets")) : null;
  const secrets = new Set((listing?.secrets ?? []).map((secret) => secret.name));
  for (const name of required) {
    if (!secrets.has(name)) missing.push({ item: `secret ${name}`, recovery: "Add the secret under Settings → Secrets and variables → Actions" });
  }

  let team = ownerTeam ?? null;
  let phasesAvailable = [];
  let scopeText = "Phases available: not checked (no --checkout given).";
  if (files) {
    missing.push(...files.missing);
    team ??= files.ownerTeam;
    const issuesRecovery = `Run: ${bootstrapCommand(`issues --repo ${gh.repo} --checkout "${resolve(checkoutDir)}"`)}`;
    const issues = await findTrackingIssues(gh);
    if (issues.tracking === null) missing.push({ item: "tracking issue", recovery: issuesRecovery });
    const groupSource = files.exportSource ?? exportSource;
    for (const phase of PHASES) {
      if (!hasPhaseIssue({ exportSource: groupSource, tooling: files.tooling, phase })) continue;
      if (issues.phases[phase] === undefined) missing.push({ item: `sub-issue for ${phase}`, recovery: issuesRecovery });
    }
    phasesAvailable = files.tooling ? deliveredPhases(files.tooling) : [];
    const deferred = PHASES.filter((phase) => !phasesAvailable.includes(phase));
    scopeText = `Phases available: ${phasesAvailable.join(", ") || "none"}. Deferred: ${deferred.join(", ") || "none"}.`;
  }

  if (team) {
    const slug = team.split("/")[1];
    const teams = (await gh.api(gh.repoPath("/teams"), { paginate: true })) ?? [];
    const permission = teams.find((entry) => entry.slug === slug)?.permission;
    if (!["push", "maintain", "admin"].includes(permission)) {
      missing.push({ item: `owner team ${team} with write access`, recovery: settingsRecovery });
    }
  }

  const complete = missing.length === 0;
  const report = complete
    ? createStageReport({ stage: "Bootstrap check", outcome: "succeeded", summary: `${gh.repo} has every bootstrap setting and secret${checkoutDir ? ", file and issue" : ""}. ${scopeText}` })
    : createStageReport({
      stage: "Bootstrap check",
      outcome: "incomplete",
      summary: `${gh.repo} is not fully bootstrapped: ${missing.length} item${missing.length === 1 ? " is" : "s are"} missing. ${scopeText}`,
      affected: missing.map((entry) => `${entry.item}: ${entry.recovery}`),
      nextAction: "Follow the recovery step for each missing item, then run check again",
      role: "operator",
    });
  return { complete, missing, phasesAvailable, report };
}
