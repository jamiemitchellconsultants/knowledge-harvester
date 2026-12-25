// Bootstrap preflight: reads only, and refuses an unready repository before anything changes (B33, B34, B36).
import { ConfigError, isDivisionDerived, missingDivisionPreconditions, missingRepositoryPreconditions, parseGroupConfig, sourcesOf } from "../../tooling/scripts/import/lib/group-config.mjs";
import { exportSourceProblem } from "./install.mjs";
import { readProtection } from "./protection.mjs";
import { createStageReport } from "../../tooling/scripts/import/lib/stage-report.mjs";

/** The Actions secrets the export needs, by auth mode. */
export const REQUIRED_SECRETS = { scoped: ["CONFLUENCE_TOKEN"], basic: ["CONFLUENCE_EMAIL", "CONFLUENCE_TOKEN"] };

/**
 * The Actions secrets a group needs: none without a Confluence source, otherwise REQUIRED_SECRETS for its auth mode.
 * @param {{exportSource?: string, confluence?: {auth?: string}}} config The raw config.
 * @returns {string[]} Secret names.
 */
export function requiredSecrets(config) {
  if (!sourcesOf(config).includes("confluence")) return [];
  return REQUIRED_SECRETS[config.confluence?.auth] ?? REQUIRED_SECRETS.scoped;
}

/**
 * Checks that a repository is ready to bootstrap, changing nothing (B33, B34, B36).
 * Problems: missing signOffReference, source choice or repository settings; any branch in the repository; branch protection that GitHub refuses to show, as it does for a private repository on the Free plan, because settings could not apply it; missing secret names.
 * Warning: fewer than two owner team members.
 * @param {{gh: import("../../tooling/scripts/import/lib/gh.mjs").Gh, inputs: import("./inputs.mjs").BootstrapInputs, defaultBranch?: string}} options The gh wrapper for the group repository, the inputs and the branch that settings will protect (default "main").
 * @returns {Promise<{ok: boolean, problems: string[], warnings: string[], report: import("../../tooling/scripts/import/lib/stage-report.mjs").StageReport}>} ok is true when there are no problems.
 */
export async function preflight({ gh, inputs, defaultBranch = "main" }) {
  const problems = [];
  const warnings = [];

  if (!String(inputs.signOffReference ?? "").trim()) {
    problems.push("signOffReference is missing: record the data-transfer sign-off reference in the inputs file.");
  }

  const config = inputs.config ?? {};
  const problem = exportSourceProblem(config);
  if (problem) problems.push(problem);
  if (sourcesOf(config).includes("repository")) {
    try {
      const parsed = parseGroupConfig(JSON.stringify(config));
      problems.push(...missingRepositoryPreconditions(parsed).filter((field) =>
        field !== "modelApprovalReference" && field !== "signOffReference"));
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      problems.push(...error.problems);
    }
  }
  if (isDivisionDerived(config)) {
    try {
      problems.push(...missingDivisionPreconditions(parseGroupConfig(JSON.stringify(config))));
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      problems.push(...error.problems);
    }
  }

  const branches = await gh.api(gh.repoPath("/branches"), { paginate: true });
  if (branches.length) {
    const names = branches.map((branch) => branch.name).join(", ");
    problems.push(`The repository ${gh.repo} is not empty (branches: ${names}). Bootstrap only prepares an empty repository; run upgrade for one already bootstrapped.`);
  }

  const { refusal, remedy } = await readProtection(gh, defaultBranch);
  if (refusal) problems.push(`Branch protection for ${defaultBranch} cannot be read, so settings could not apply it. GitHub says: ${refusal}. ${remedy}`);

  const [org, slug] = String(inputs.ownerTeam).split("/");
  const members = await gh.api(`orgs/${org}/teams/${slug}/members`, { paginate: true });
  if (members.length < 2) {
    const n = members.length;
    warnings.push(`The owner team ${inputs.ownerTeam} has ${n} member${n === 1 ? "" : "s"}. Whoever opens a phase pull request cannot approve it, so reviews need at least two members.`);
  }

  const required = requiredSecrets(config);
  const listing = required.length ? await gh.api(gh.repoPath("/actions/secrets")) : null;
  const present = new Set((listing?.secrets ?? []).map((secret) => secret.name));
  const missing = required.filter((name) => !present.has(name));
  if (missing.length) {
    problems.push(`Missing Actions secrets: ${missing.join(", ")}. Add them under Settings → Secrets and variables → Actions; bootstrap checks names only.`);
  }

  const ok = problems.length === 0;
  const report = ok
    ? createStageReport({ stage: "Bootstrap preflight", outcome: "succeeded", summary: `${gh.repo} is ready to bootstrap.`, affected: warnings })
    : createStageReport({
      stage: "Bootstrap preflight",
      outcome: "failed",
      summary: `${gh.repo} is not ready to bootstrap; nothing was changed.`,
      affected: problems,
      nextAction: "Fix the problems listed and run preflight again",
      role: "operator",
    });
  return { ok, problems, warnings, report };
}
