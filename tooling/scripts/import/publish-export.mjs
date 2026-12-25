// Publishes a completed export to import/export (C6, ADR 0002). With no Export pull request open the
// branch is replaced; with one open, a replacement is stacked only on the revision the dispatch names (B47, B48).
// It runs only after the exporter completed, so a run that did not finish publishes nothing (B49).
import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CommandError } from "./lib/exec.mjs";
import { createGh } from "./lib/gh.mjs";
import { createGit } from "./lib/git.mjs";
import { isProgram } from "./lib/is-program.mjs";
import { ConfigError, loadGroupConfig, sourcesOf } from "./lib/group-config.mjs";
import { EXTRACT_FOLDER, REPOSITORY_MANIFEST_PATH, clearConfluenceContent } from "./lib/repository-manifest.mjs";
import { createStageReport, emitStageReport } from "./lib/stage-report.mjs";
import { EXPORT_TEMPLATE_PATH, exportPrBody, openExportPrUrl } from "./lib/export-pr.mjs";
import { fingerprintLine, prFingerprint } from "./lib/fingerprint.mjs";
import { loadPhaseIssues, phaseMarker } from "./gate/tracking.mjs";

/** The branch the export publishes to. */
export const EXPORT_BRANCH = "import/export";

/**
 * @typedef {{action: "replace-branch"} | {action: "stack", base: string, prNumber: number} | {action: "refuse", reason: string}} PublishDecision
 */

/**
 * Decides how a completed run publishes (B47, B48).
 * - No open Export pull request: replace the branch, whatever replaceRevision says.
 * - An open one and no replaceRevision: refuse.
 * - An open one and a replaceRevision that is not its head: refuse.
 * - An open one and its head named: stack on it.
 * @param {{openPr: {number: number, headSha: string}|null, replaceRevision: string}} input The open pull request from EXPORT_BRANCH, and the dispatch input ("" when empty).
 * @returns {PublishDecision} The decision.
 */
export function decidePublish({ openPr, replaceRevision }) {
  if (!openPr) return { action: "replace-branch" };
  const given = (replaceRevision ?? "").trim();
  const { number, headSha } = openPr;
  if (!given) {
    return {
      action: "refuse",
      reason: `Export pull request #${number} is open. To replace the revision under review, dispatch the export again with replace-revision set to ${headSha}.`,
    };
  }
  if (given !== headSha) {
    return {
      action: "refuse",
      reason: `replace-revision ${given} is not the head of Export pull request #${number} (${headSha}); the pull request has moved to a different revision. Request replacement of the current revision.`,
    };
  }
  return { action: "stack", base: headSha, prNumber: number };
}

/**
 * Finds the open pull request whose head is EXPORT_BRANCH in this repository.
 * @param {import("./lib/gh.mjs").Gh} gh The wrapper.
 * @returns {Promise<{number: number, headSha: string}|null>} The pull request, or null.
 */
export async function findOpenExportPr(gh) {
  const owner = gh.repo.split("/")[0];
  const pulls = await gh.api(gh.repoPath(`/pulls?state=open&head=${owner}:${EXPORT_BRANCH}`));
  const pr = Array.isArray(pulls) ? pulls[0] : null;
  return pr ? { number: pr.number, headSha: pr.head.sha } : null;
}

/**
 * The commit message for a published export, with trailers.
 * @param {{runUrl: string, replaces: string|null}} input The workflow run URL and the replaced revision, or null.
 * @returns {string} "export: publish Confluence export\n\nExport-Run: <runUrl>" plus "\nReplaces-Export: <sha>" when replacing.
 */
export function commitMessage({ runUrl, replaces }) {
  return `export: publish Confluence export\n\nExport-Run: ${runUrl}${replaces ? `\nReplaces-Export: ${replaces}` : ""}`;
}

/**
 * Commits <cwd>/content, apart from the repository extract, as the only change on top of the base revision and pushes it to EXPORT_BRANCH.
 * - replace-branch: the base is origin/<defaultBranch>, pushed with --force.
 * - stack: the base is decision.base, fetched from origin and pushed without force, so a moved branch rejects the push (B48).
 * Uses a temporary detached worktree in workDir and removes it afterwards. Every file of the export is staged, also one that an ignore rule matches.
 * A git command that fails is not thrown: it is returned as the reason, with the next action and the role where they differ from the caller's own.
 * @param {{git: import("./lib/git.mjs").Git, cwd: string, workDir: string, defaultBranch: string, decision: PublishDecision, runUrl: string}} options git for the checkout at cwd, the scratch folder, the default branch, the decision and the run URL.
 * @returns {Promise<{published: true, revision: string} | {published: false, reason: string, nextAction?: string, role?: string}>} The pushed commit, or why nothing was published.
 */
export async function publishExport({ git, cwd, workDir, defaultBranch, decision, runUrl }) {
  const stack = decision.action === "stack";
  try {
    await git.run("fetch", "origin", defaultBranch);
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    return {
      published: false,
      reason: `The default branch ${defaultBranch} could not be fetched from origin, so nothing was published. ${error.message}`,
      nextAction: "Check that the workflow can read the repository, then dispatch the export again",
      role: "repository administrator",
    };
  }
  if (stack) {
    try {
      await git.run("fetch", "origin", EXPORT_BRANCH);
      await git.run("cat-file", "-e", `${decision.base}^{commit}`);
    } catch {
      return { published: false, reason: `The revision ${decision.base} of ${EXPORT_BRANCH} could not be fetched from origin, so nothing was published.` };
    }
  }

  const base = stack ? decision.base : `origin/${defaultBranch}`;
  const inWorktree = (...args) => git.run("-C", workDir, ...args);
  const notCommitted = (error) => {
    if (!(error instanceof CommandError)) throw error;
    return {
      published: false,
      reason: `The export could not be committed, so nothing was published. ${error.message}`,
      nextAction: "Report this to the tooling maintainers with this run's log",
      role: "operator",
    };
  };
  try {
    await git.run("worktree", "add", "--detach", workDir, base);
  } catch (error) {
    return notCommitted(error);
  }
  try {
    try {
      // The repository extract has its own pull requests, so the branch's copy stays whatever this checkout holds.
      clearConfluenceContent(workDir);
      cpSync(join(cwd, "content"), join(workDir, "content"), { recursive: true, filter: (path) => path !== join(cwd, EXTRACT_FOLDER) });
      // Forced, because an ignore rule of the group repository or the runner would silently leave an exported file out.
      await inWorktree("add", "--force", "--all", "content");
      if (await inWorktree("status", "--porcelain", "--", "content") === "") {
        return {
          published: false,
          reason: stack
            ? `The export is the same as the revision ${decision.base} under review, so there was nothing to publish.`
            : `The export is the same as the one ${defaultBranch} already holds, so there was nothing to publish.`,
          nextAction: "Nothing is needed unless a different export was expected; in that case check the selection and dispatch the export again",
          role: "owner team",
        };
      }
      await inWorktree("commit", "-m", commitMessage({ runUrl, replaces: stack ? decision.base : null }));
    } catch (error) {
      return notCommitted(error);
    }
    const target = `HEAD:refs/heads/${EXPORT_BRANCH}`;
    try {
      await inWorktree("push", ...(stack ? [] : ["--force"]), "origin", target);
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
      // Only the push that is not forced can fail because the branch moved (B48).
      if (stack) {
        return {
          published: false,
          reason: `The push to ${EXPORT_BRANCH} was rejected: the branch moved during the run, so the published result was left in place. ${error.message}`,
        };
      }
      return {
        published: false,
        reason: `The push to ${EXPORT_BRANCH} was rejected, so nothing was published. ${error.message}`,
        nextAction: `Check that the workflow may write to ${EXPORT_BRANCH}: its contents permission, and any branch protection or repository rule that covers the branch. Then dispatch the export again`,
        role: "repository administrator",
      };
    }
    return { published: true, revision: await inWorktree("rev-parse", "HEAD") };
  } finally {
    await git.run("worktree", "remove", "--force", workDir).catch(() => {});
  }
}

/**
 * Whether the Export pull request of the Confluence export closes the Export sub-issue (B6): it does unless the group has a repository source whose export is not on the default branch yet, in which case the gate would refuse the closing line.
 * @param {{cwd: string, git: import("./lib/git.mjs").Git, defaultBranch: string}} input The checkout, its git and the default branch, fetched as origin/<defaultBranch>.
 * @returns {Promise<boolean>} False only when the repository export is known to be still to come; true when the group config cannot be read.
 */
export async function closesExportIssue({ cwd, git, defaultBranch }) {
  let config;
  try {
    config = loadGroupConfig(cwd);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return true;
  }
  if (!sourcesOf(config).includes("repository")) return true;
  return await git.show(`origin/${defaultBranch}`, REPOSITORY_MANIFEST_PATH).catch(() => null) !== null;
}

/**
 * The fingerprint of the Export pull request for a published revision, or null when git cannot work it out.
 * @param {string} cwd The checkout.
 * @param {string} defaultBranch The base branch, fetched as origin/<defaultBranch>.
 * @param {string} revision The published commit.
 * @returns {Promise<string|null>} 12 hex characters, or null.
 */
async function exportFingerprint(cwd, defaultBranch, revision) {
  try {
    return await prFingerprint({ cwd, base: `origin/${defaultBranch}`, head: revision });
  } catch {
    return null;
  }
}

/** The Export template from the checkout, or a minimal one when it is not installed. */
function exportTemplate(cwd) {
  const path = join(cwd, EXPORT_TEMPLATE_PATH);
  return existsSync(path)
    ? readFileSync(path, "utf8")
    : `${phaseMarker("Export")}\nCloses #<the Export sub-issue number>\n\nExport revision: <the export revision>\n`;
}

const REQUIRED_ENV = ["GITHUB_REPOSITORY", "GITHUB_SERVER_URL", "GITHUB_RUN_ID", "DEFAULT_BRANCH", "RUNNER_TEMP"];

/**
 * Workflow entry point. It reads REPLACE_REVISION, DEFAULT_BRANCH, GITHUB_REPOSITORY, GITHUB_SERVER_URL, GITHUB_RUN_ID and RUNNER_TEMP from env; finds the open Export pull request; decides; publishes; and prints a stage report.
 * Exit 2, before any change, when a variable is missing or there is no content/manifest.json to publish.
 * @param {{cwd: string, env: Record<string, string|undefined>, gh?: import("./lib/gh.mjs").Gh, git?: import("./lib/git.mjs").Git, stdout?: {write(t: string): unknown}}} options Injectable context.
 * After stacking a replacement it starts import-gate for the pull request, because a push made with the workflow token starts no checks.
 * A gh or git command that fails ends in a stage report that says whether anything was published (B69).
 * @returns {Promise<number>} 0 published, 1 refused, rejected, failed, or published without the gate started, 2 could not run.
 */
export async function main({ cwd, env, gh, git, stdout = process.stdout }) {
  const emit = (fields) => emitStageReport(createStageReport({ stage: "Export publish", ...fields }), { stdout, env });
  try {
    return await publish({ cwd, env, gh, git, emit });
  } catch (error) {
    emit({
      outcome: "failed",
      summary: `Publishing stopped on an error it did not expect: ${error.message}`,
      affected: [`${EXPORT_BRANCH}: it may or may not hold this run's export; a published export's commit message names this run`],
      nextAction: `Look at ${EXPORT_BRANCH}, then report this to the tooling maintainers with this run's log`,
      role: "operator",
    });
    return 1;
  }
}

/** The steps of main, which reports whatever they throw. */
async function publish({ cwd, env, gh, git, emit }) {

  const missing = REQUIRED_ENV.filter((name) => !env[name]);
  if (missing.length) {
    emit({
      outcome: "failed",
      summary: `Publishing cannot start: ${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} not set.`,
      affected: missing,
      nextAction: "Run publishing from the import-export workflow, which sets these variables",
      role: "operator",
    });
    return 2;
  }
  if (!existsSync(join(cwd, "content", "manifest.json"))) {
    emit({
      outcome: "failed",
      summary: "Publishing cannot start: there is no content/manifest.json, so no completed export to publish.",
      affected: ["content/manifest.json"],
      nextAction: "Dispatch the export again; publishing runs only after a completed export",
      role: "owner team",
    });
    return 2;
  }

  const ghClient = gh ?? createGh({ repo: env.GITHUB_REPOSITORY });
  const gitClient = git ?? createGit({ cwd });
  const runUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
  let openPr;
  try {
    openPr = await findOpenExportPr(ghClient);
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    emit({
      outcome: "failed",
      summary: `The open pull requests could not be read from GitHub, so nothing was published. ${error.message}`,
      nextAction: "Check that the import-export workflow's token may read pull requests, then dispatch the export again",
      role: "repository administrator",
    });
    return 1;
  }
  const decision = decidePublish({ openPr, replaceRevision: env.REPLACE_REVISION ?? "" });
  const refused = ({ reason, nextAction = "Check the open Export pull request and dispatch again if a replacement is wanted", role = "owner team" }) => {
    emit({ outcome: "failed", summary: reason, nextAction, role });
    return 1;
  };
  if (decision.action === "refuse") return refused(decision);

  const result = await publishExport({
    git: gitClient, cwd, workDir: `${env.RUNNER_TEMP}/export-publish`, defaultBranch: env.DEFAULT_BRANCH, decision, runUrl,
  });
  if (!result.published) return refused(result);

  if (decision.action === "stack") {
    // A push made with the workflow token starts no workflow runs, so import-gate would never check the
    // replacement. A workflow_dispatch is the exception, so the gate is started for the pull request here (B48).
    const dispatch = ["workflow", "run", "import-gate.yml", "--repo", ghClient.repo, "--ref", EXPORT_BRANCH, "-f", `pr=${decision.prNumber}`];
    try {
      await ghClient.run(dispatch);
    } catch (error) {
      emit({
        outcome: "incomplete",
        summary: `Published the replacement export ${result.revision} on top of ${decision.base} in ${EXPORT_BRANCH}, but import-gate could not be started for pull request #${decision.prNumber}, so it cannot merge yet.`,
        outputs: [EXPORT_BRANCH, result.revision],
        affected: [error.message],
        nextAction: `Start the gate on the replacement: gh ${dispatch.join(" ")}`,
        role: "owner team",
      });
      return 1;
    }
    const fingerprint = await exportFingerprint(cwd, env.DEFAULT_BRANCH, result.revision);
    const bodyEdit = fingerprint
      ? `In pull request #${decision.prNumber}'s body, set "Export revision: ${result.revision.slice(0, 7)}" and replace the footer with "${fingerprintLine(fingerprint)}"; editing the body re-runs its checks on the replacement. Then review the replacement; approval must cover the new revision`
      : `In pull request #${decision.prNumber}'s body, set "Export revision: ${result.revision.slice(0, 7)}" and update its AI-Fingerprint footer; editing the body re-runs its checks on the replacement. Then review the replacement; approval must cover the new revision`;
    emit({
      outcome: "succeeded",
      summary: `Published the replacement export ${result.revision} on top of ${decision.base} in ${EXPORT_BRANCH}. Started import-gate for pull request #${decision.prNumber} on the replacement.`,
      outputs: [EXPORT_BRANCH, result.revision, ...(fingerprint ? [fingerprintLine(fingerprint)] : [])],
      nextAction: bodyEdit,
      role: "owner team",
    });
  } else {
    const fingerprint = await exportFingerprint(cwd, env.DEFAULT_BRANCH, result.revision);
    let exportIssue = null;
    try {
      exportIssue = (await loadPhaseIssues(ghClient)).Export?.number ?? null;
    } catch {
      // Without the sub-issue the body keeps its Closes placeholder for the owner team to fill.
    }
    const closes = await closesExportIssue({ cwd, git: gitClient, defaultBranch: env.DEFAULT_BRANCH });
    const staysOpen = closes ? "" : " Its body does not close the Export sub-issue, because the repository source has no approved export yet: the pull request for that source closes it.";
    const nextAction = fingerprint
      ? `Open the Export pull request with this link, which fills in its body, including the AI-Fingerprint footer: ${openExportPrUrl({
        serverUrl: env.GITHUB_SERVER_URL,
        repo: env.GITHUB_REPOSITORY,
        defaultBranch: env.DEFAULT_BRANCH,
        title: `Export ${result.revision.slice(0, 7)}`,
        body: exportPrBody({ template: exportTemplate(cwd), exportIssue, revision: result.revision, fingerprint, closes }),
      })}`
      : `Open the Export pull request from import/export with the export template, and fill in its AI-Fingerprint footer${closes ? "" : "; delete its Closes line"}`;
    emit({
      outcome: "succeeded",
      summary: `Published the export ${result.revision} to ${EXPORT_BRANCH}.${fingerprint ? staysOpen : ""}`,
      outputs: [EXPORT_BRANCH, result.revision, ...(fingerprint ? [fingerprintLine(fingerprint)] : [])],
      nextAction,
      role: "owner team",
    });
  }
  return 0;
}

if (isProgram(import.meta.url)) {
  process.exitCode = await main({ cwd: process.cwd(), env: process.env });
}
