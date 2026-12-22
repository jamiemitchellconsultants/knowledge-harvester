#!/usr/bin/env node
// The operator's bootstrap CLI (C1): prepares an empty group repository for a Confluence import.
// Usage: node bootstrap/confluence-import.mjs <preflight|settings|check|install|issues|upgrade> [--repo owner/name] [--inputs file] [--checkout dir] [--scope scope] [--kit dir] [--branch name] [--add-repository file] [--add-division file] [--add-confluence file] [--tooling dir] [--dry-run] [--acceptance]
import { createInterface } from "node:readline/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createGh } from "../tooling/scripts/import/lib/gh.mjs";
import { createGit } from "../tooling/scripts/import/lib/git.mjs";
import { emitStageReport } from "../tooling/scripts/import/lib/stage-report.mjs";
import { readInputs } from "./lib/inputs.mjs";
import { preflight } from "./lib/preflight.mjs";
import { planSettings, applySettings } from "./lib/settings.mjs";
import { checkReadiness } from "./lib/readiness.mjs";
import { installKitSourceGraph, installTooling, repositoryBrowserUrl } from "./lib/install.mjs";
import { installedScope, runUpgrade } from "./lib/upgrade.mjs";
import { ensureTrackingIssues } from "./lib/issues.mjs";
import { readToolingVersion, TOOL_ROOT } from "./lib/tool-root.mjs";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createStageReport } from "../tooling/scripts/import/lib/stage-report.mjs";
import { parseToolingManifest, TOOLING_MANIFEST_FILE } from "../tooling/scripts/import/lib/tooling-manifest.mjs";
import { GROUP_CONFIG_FILE, parseGroupConfig } from "../tooling/scripts/import/lib/group-config.mjs";

const COMMANDS = ["preflight", "settings", "check", "install", "issues", "upgrade"];
const OPTIONS = { "--repo": "repo", "--inputs": "inputs", "--checkout": "checkout", "--scope": "scope", "--kit": "kit", "--branch": "branch", "--add-repository": "addRepository", "--add-division": "addDivision", "--add-confluence": "addConfluence", "--tooling": "tooling" };
/** The branch an upgrade is committed on; the default branch is protected after bootstrap. */
const UPGRADE_BRANCH = "import/tooling-upgrade";

/** The folder to install from: this repository's tooling/, or another that an acceptance run names; and how a report says so. */
function toolingFolder(tooling) {
  return tooling === undefined ? { toolingRoot: join(TOOL_ROOT, "tooling"), from: "" } : { toolingRoot: resolve(tooling), from: ` The tooling came from ${resolve(tooling)}, for acceptance.` };
}

/**
 * The install command: installs the scope's tooling into a checkout, then commits and pushes it.
 * @param {{checkout?: string, inputs: import("./lib/inputs.mjs").BootstrapInputs|null, scope?: string, kit?: string, acceptance?: true, tooling?: string}} args Parsed arguments; kit is the operator's kit checkout, required for the full scope (B32); acceptance writes the acceptance marker (ADR 0007); tooling, for acceptance only, is another folder to install from.
 * @returns {Promise<import("../tooling/scripts/import/lib/stage-report.mjs").StageReport>} The install report.
 */
async function install({ checkout, inputs, scope, kit, acceptance, tooling }) {
  if (!checkout || !inputs || !scope) throw new Error("install needs --checkout, --inputs and --scope");
  const toolingVersion = await readToolingVersion();
  const target = resolve(checkout), { toolingRoot, from } = toolingFolder(tooling);
  const { report } = await installTooling({ toolingRoot, target, scope, toolingVersion, inputs, acceptance: acceptance === true, ...(kit ? { kitCheckout: resolve(kit) } : {}) });
  const git = createGit({ cwd: target });
  await git.run("add", "-A");
  await git.run("commit", "-m", `chore(import): install confluence-import tooling (${scope})`);
  await git.run("push", "origin", "HEAD");
  return { ...report, summary: report.summary + from };
}

/** The operator's settings for a source to add, from the file an option names. Its messages repeat nothing from the file, which may hold a credential by mistake. */
function readAddition(path, option) {
  try {
    return JSON.parse(readFileSync(resolve(path), "utf8"));
  } catch {
    throw new Error(`the file that ${option} names cannot be read as JSON`);
  }
}

/** What the upgrade report calls each source it can add to the group config. */
const ADDED = { repository: "the source repository", division: "division evidence", confluence: "a Confluence export" };
/** What comes after the upgrade's pull request merges, for each source it adds. */
const NEXT_AFTER_ADDING = {
  repository: "The owner team can then run the repository-export skill",
  division: "The owner team can then run the division-export skill",
  confluence: "Then add the Confluence secrets as for a new Confluence group, run issues, which reopens the Export sub-issue, and run the Confluence export",
};

/** Refuses local edits to the group config, which the upgrade would commit along with the settings it adds (B4). */
async function refuseEditedConfig(git) {
  const edited = await git.run("status", "--porcelain", "--", GROUP_CONFIG_FILE);
  if (edited) throw new Error(`${GROUP_CONFIG_FILE} has changes that are not committed; commit or undo them first, because the upgrade changes nothing there but the settings of the source it adds`);
}

/**
 * The upgrade command (B4, B37, B64): plans the upgrade, prints it with locally edited files first, and unless dryRun applies it, commits it on import/tooling-upgrade and pushes that branch.
 * When the scope widens to full, it also installs the kit's source graph from --kit with the group namespace from confluence-import.json and the repository's browser URL (installKitSourceGraph, B32), and commits the files the kit installer changed.
 * The browser URL comes from --repo when given, otherwise from the checkout's origin remote.
 * With --add-repository it also adds the SourceRepository in that file to the group config, and commits the config. With --add-division it adds the division evidence in that file to the group config (B2), and with --add-confluence a Confluence export to a division group (B63); each commits the config. Without any of them, the config is never touched.
 * When the upgrade ships the reader's note and ontology.config.json does not ignore it, it adds READING.md to ignorePaths there and commits that file too.
 * @param {{checkout?: string, scope?: string, kit?: string, repo?: string, addRepository?: string, addDivision?: string, addConfluence?: string, tooling?: string, dryRun?: boolean}} args Parsed arguments; tooling, for acceptance only, is another folder to read the tooling from.
 * @param {{stdout?: {write(t: string): unknown}}} io Where the plan goes.
 * @returns {Promise<import("../tooling/scripts/import/lib/stage-report.mjs").StageReport>} The upgrade report.
 * @throws {Error} "--kit is required for the full scope" when the scope widens to full without --kit; or, with --add-repository, --add-division or --add-confluence, a file that cannot be read, settings that cannot be added, or a group config with uncommitted changes.
 */
async function upgrade({ checkout, scope, kit, repo, addRepository, addDivision, addConfluence, tooling, dryRun }, io) {
  if (!checkout) throw new Error("upgrade needs --checkout");
  const { toolingRoot, from } = toolingFolder(tooling);
  const target = resolve(checkout);
  const current = installedScope(parseToolingManifest(readFileSync(join(target, TOOLING_MANIFEST_FILE), "utf8")));
  const widensToFull = current !== "full" && (scope ?? current) === "full";
  if (widensToFull && !kit) throw new Error("--kit is required for the full scope");
  const toolingVersion = await readToolingVersion();
  const git = createGit({ cwd: target });
  const addition = addRepository === undefined ? undefined : readAddition(addRepository, "--add-repository");
  const division = addDivision === undefined ? undefined : readAddition(addDivision, "--add-division");
  const confluence = addConfluence === undefined ? undefined : readAddition(addConfluence, "--add-confluence");
  if (addition !== undefined || division !== undefined || confluence !== undefined) await refuseEditedConfig(git);
  // The plan, locally edited files first, is printed before anything is written (B64).
  const plan = runUpgrade({ toolingRoot, target, scope, addition, division, confluence, toolingVersion, dryRun: Boolean(dryRun), stdout: io.stdout ?? process.stdout });
  const count = plan.add.length + plan.replace.length + plan.remove.length;
  const ignored = plan.ignore.join(", ");
  const report = (fields) => createStageReport({ stage: "Bootstrap upgrade", role: "operator", ...fields });
  if (dryRun) return report({ outcome: "succeeded", summary: `Dry run: ${count} tooling file${count === 1 ? "" : "s"} would change for the ${plan.scope} scope${plan.configText ? `, and ${ADDED[plan.adds]} would be added` : ""}${ignored ? `, and ${ignored} would be added to ignorePaths in ontology.config.json` : ""}. Nothing was written.${from}`, nextAction: "Run upgrade again without --dry-run to apply it" });
  if (count === 0 && !plan.configText && !ignored) return report({ outcome: "succeeded", summary: `The tooling is already at ${toolingVersion} for the ${plan.scope} scope.${from}` });
  await git.run("checkout", "-B", UPGRADE_BRANCH);
  const kitChanged = [];
  if (widensToFull) {
    const changed = async () => new Set((await git.run("ls-files", "--modified", "--others", "--exclude-standard")).split("\n").filter(Boolean));
    const before = await changed();
    const origin = repo ?? await git.run("remote", "get-url", "origin").catch(() => "");
    const { namespace } = parseGroupConfig(readFileSync(join(target, GROUP_CONFIG_FILE), "utf8"));
    await installKitSourceGraph({ target, kitCheckout: resolve(kit), namespace, repositoryUrl: repositoryBrowserUrl(origin) });
    kitChanged.push("ontology.config.json", ...[...(await changed())].filter((path) => !before.has(path) && path !== "ontology.config.json"));
  }
  await git.run("add", "-A", "--", ...[...plan.add, ...plan.replace, ...plan.remove, TOOLING_MANIFEST_FILE, ...(plan.configText ? [GROUP_CONFIG_FILE] : []), ...(ignored ? ["ontology.config.json"] : []), ...kitChanged]);
  await git.run("commit", "-m", `chore(import): upgrade confluence-import tooling to ${toolingVersion}`);
  await git.run("push", "-u", "origin", UPGRADE_BRANCH);
  return report({
    outcome: "succeeded",
    summary: `Upgraded ${count} tooling file${count === 1 ? "" : "s"} to ${toolingVersion} for the ${plan.scope} scope, on ${UPGRADE_BRANCH}.${plan.configText ? ` Added ${ADDED[plan.adds]}.` : ""}${ignored ? ` Added ${ignored} to ignorePaths in ontology.config.json.` : ""}${plan.configText || ignored ? " Every other setting is as it was." : ""}${from}`,
    outputs: [TOOLING_MANIFEST_FILE, ...(plan.configText ? [GROUP_CONFIG_FILE] : []), ...(ignored ? ["ontology.config.json"] : [])],
    nextAction: `Open a pull request from ${UPGRADE_BRANCH} into the default branch; once it is merged, run issues to bring the phase sub-issues up to date${plan.configText ? `. ${NEXT_AFTER_ADDING[plan.adds]}` : ""}`,
  });
}

/**
 * Parses CLI arguments: a command (preflight, settings, check, install, issues or upgrade), then --repo, --inputs, --checkout, --scope, --kit and --branch, --add-repository, --add-division, --add-confluence and the --dry-run flag for upgrade, --tooling for install and upgrade, and the --acceptance flag for install.
 * @param {string[]} argv process.argv.slice(2).
 * @returns {{command: string, repo?: string, inputs?: string, checkout?: string, scope?: string, kit?: string, branch: string, addRepository?: string, addDivision?: string, addConfluence?: string, tooling?: string, dryRun?: true, acceptance?: true}} branch defaults to "main"; dryRun is set only when --dry-run is given, and acceptance only when --acceptance is given.
 * @throws {Error} On an unknown command or option, --dry-run, --add-repository, --add-division or --add-confluence with a command other than upgrade, --tooling with a command other than install or upgrade, or --acceptance with a command other than install.
 */
export function parseArgs(argv) {
  const [command, ...args] = argv;
  if (!COMMANDS.includes(command)) throw new Error(`unknown command ${JSON.stringify(command)}; expected one of ${COMMANDS.join(", ")}`);
  const parsed = { command, branch: "main" };
  const rest = args.filter((arg) => arg !== "--dry-run" && arg !== "--acceptance");
  if (args.includes("--dry-run")) {
    if (command !== "upgrade") throw new Error("--dry-run applies only to upgrade");
    parsed.dryRun = true;
  }
  if (args.includes("--acceptance")) {
    if (command !== "install") throw new Error("--acceptance applies only to install");
    parsed.acceptance = true;
  }
  for (let i = 0; i < rest.length; i += 2) {
    const key = OPTIONS[rest[i]];
    if (!key) throw new Error(`unknown option ${rest[i]}`);
    if (rest[i + 1] === undefined) throw new Error(`option ${rest[i]} needs a value`);
    if (key === "addRepository" && command !== "upgrade") throw new Error("--add-repository applies only to upgrade");
    if (key === "addDivision" && command !== "upgrade") throw new Error("--add-division applies only to upgrade");
    if (key === "addConfluence" && command !== "upgrade") throw new Error("--add-confluence applies only to upgrade");
    if (key === "tooling" && !["install", "upgrade"].includes(command)) throw new Error("--tooling applies only to install and upgrade");
    parsed[key] = rest[i + 1];
  }
  return parsed;
}

/**
 * Asks the operator to confirm a plan on the terminal; only "yes" or "y" (any case) counts as yes.
 * @param {string} planText The changes to show.
 * @returns {Promise<boolean>} True on an explicit yes.
 */
async function confirmOnTerminal(planText) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.stdout.write(`Bootstrap will make these GitHub changes:\n${planText}\n`);
    const answer = await rl.question("Apply these changes? Type yes to continue: ");
    return /^(y|yes)$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

/**
 * Runs the CLI.
 * @param {string[]} argv Arguments after the script name.
 * @param {{stdout?: {write(t: string): unknown}, env?: Record<string, string|undefined>}} [io] Where reports go; defaults to the process.
 * @returns {Promise<number>} 0 succeeded, 1 failed or incomplete, 2 could not run.
 */
export async function main(argv, io = {}) {
  try {
    const args = parseArgs(argv);
    if (args.command === "upgrade") {
      emitStageReport(await upgrade(args, io), io);
      return 0;
    }
    const inputs = args.inputs ? readInputs(args.inputs) : null;
    if (args.command === "install") {
      const report = await install({ checkout: args.checkout, inputs, scope: args.scope, kit: args.kit, acceptance: args.acceptance === true, tooling: args.tooling });
      emitStageReport(report, io);
      return 0;
    }
    const repo = args.repo ?? inputs?.repo;
    if (!repo) throw new Error("--repo (or an inputs file naming repo) is required");
    const gh = createGh({ repo });
    let report;
    if (args.command === "preflight") {
      if (!inputs) throw new Error("preflight needs --inputs");
      report = (await preflight({ gh, inputs })).report;
    } else if (args.command === "settings") {
      if (!inputs) throw new Error("settings needs --inputs, for the owner team");
      report = (await applySettings({ gh, plan: planSettings({ defaultBranch: args.branch, ownerTeam: inputs.ownerTeam }), confirm: confirmOnTerminal })).report;
    } else if (args.command === "issues") {
      if (!args.checkout) throw new Error("issues needs --checkout");
      const tooling = parseToolingManifest(readFileSync(join(args.checkout, TOOLING_MANIFEST_FILE), "utf8"));
      const config = parseGroupConfig(readFileSync(join(args.checkout, GROUP_CONFIG_FILE), "utf8"));
      const result = await ensureTrackingIssues({ gh, groupName: config.group.name || config.group.slug, tooling, exportSource: config.exportSource, confluenceExported: existsSync(join(args.checkout, "content/manifest.json")) });
      const numbers = Object.entries(result.phases).map(([phase, n]) => `${phase} #${n}`).join(", ");
      report = createStageReport({
        stage: "Bootstrap issues",
        outcome: "succeeded",
        summary: `Tracking issue #${result.tracking}; phase sub-issues: ${numbers}. Created this time: ${result.created.join(", ") || "none"}. Updated: ${result.updated.join(", ") || "none"}.${result.reopened.length ? ` Reopened: ${result.reopened.join(", ")}.` : ""}`,
        nextAction: "Run check to confirm the repository is ready",
        role: "operator",
      });
    } else {
      const auth = inputs?.config?.confluence?.auth ?? "scoped";
      report = (await checkReadiness({
        gh, defaultBranch: args.branch, auth, exportSource: inputs?.config?.exportSource,
        ...(args.checkout ? { checkoutDir: args.checkout } : {}),
        ...(inputs?.ownerTeam ? { ownerTeam: inputs.ownerTeam } : {}),
      })).report;
    }
    emitStageReport(report, io);
    return report.outcome === "succeeded" ? 0 : 1;
  } catch (error) {
    process.stderr.write(`confluence-import: ${error.message}\n`);
    return 2;
  }
}

/**
 * Whether Node was started with this file, also when the path it was given goes through a symbolic link.
 * @param {string|undefined} started process.argv[1].
 * @returns {boolean} True when this file is the program; false when it was imported.
 */
function isProgram(started) {
  return Boolean(started) && existsSync(started) && realpathSync(started) === realpathSync(fileURLToPath(import.meta.url));
}

if (isProgram(process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}
