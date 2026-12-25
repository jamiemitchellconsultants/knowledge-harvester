#!/usr/bin/env node
// The operator's bootstrap CLI (C1): prepares an empty group repository for a Confluence import.
// Usage: node bootstrap/confluence-import.mjs <preflight|settings|check|install|issues|upgrade> [--repo owner/name] [--inputs file] [--checkout dir] [--scope scope] [--kit dir] [--branch name] [--add-repository file] [--add-division file] [--add-confluence file] [--tooling dir] [--dry-run] [--acceptance]
import { createInterface } from "node:readline/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createGh } from "../tooling/scripts/import/lib/gh.mjs";
import { createGit } from "../tooling/scripts/import/lib/git.mjs";
import { emitStageReport } from "../tooling/scripts/import/lib/stage-report.mjs";
import { readInputs } from "./lib/inputs.mjs";
import { preflight } from "./lib/preflight.mjs";
import { planSettings, applySettings } from "./lib/settings.mjs";
import { checkReadiness } from "./lib/readiness.mjs";
import { installKitSourceGraph, installTooling, repositoryBrowserUrl } from "./lib/install.mjs";
import { ADDED, applyUpgrade, installedScope, runUpgrade } from "./lib/upgrade.mjs";
import { ensureTrackingIssues } from "./lib/issues.mjs";
import { readToolingVersion, TOOL_ROOT } from "./lib/tool-root.mjs";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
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
 * Finds what the upgrade's push has to replace on origin, before anything is written (issue 196).
 * The branch of an earlier upgrade usually stays on GitHub after its pull request merges, and a push from the newer default branch cannot fast-forward it.
 * @param {import("../tooling/scripts/import/lib/git.mjs").Git} git Git in the group checkout.
 * @param {string} target The checkout, for the command the refusal gives.
 * @returns {Promise<string|null>} The commit origin has on import/tooling-upgrade, when HEAD already holds every change on it, as an ancestor or as a commit with the same changes (a squash or rebase merge of the upgrade's commit), so the push may replace it; null when origin has no such branch.
 * @throws {Error} When origin cannot be read, or when its branch holds changes that HEAD does not; the message says what to do, and that nothing was written.
 */
async function replaceableUpgradeBranch(git, target) {
  const ref = `refs/heads/${UPGRADE_BRANCH}`;
  let listed;
  try {
    listed = await git.run("ls-remote", "--heads", "origin", ref);
  } catch (error) {
    throw new Error(`origin, which the upgrade pushes to, cannot be read: ${error.message}. Nothing was written`);
  }
  const commit = listed.split("\n").map((line) => line.split(/\s+/)).find(([, name]) => name === ref)?.[0];
  if (!commit) return null;
  await git.run("fetch", "--quiet", "origin", ref);
  const missing = (await git.run("cherry", "HEAD", commit)).split("\n").filter((line) => line.startsWith("+"));
  if (missing.length) throw new Error(`origin already has ${UPGRADE_BRANCH}, and it holds changes that this checkout does not, so the upgrade's push would be refused. Nothing was written. Merge or close that branch's pull request, update this checkout to the newest default branch, then run upgrade again. If this message comes back, delete the branch with \`git -C "${target}" push origin --delete ${UPGRADE_BRANCH}\`, then run upgrade again`);
  return commit;
}

/**
 * Refuses to call the tooling up to date while the checkout holds an upgrade that never reached origin (issue 196): one that was stopped before its commit, or whose commit was never pushed.
 * It is called only when the files on disk already match the tooling, so a tooling file that is not committed is the upgrade's own content and not the group's edit.
 * Whether origin has the commit is read from the remote-tracking branches, which only a push or a fetch moves; nothing is asked of origin.
 * @param {import("../tooling/scripts/import/lib/git.mjs").Git} git Git in the group checkout.
 * @param {string} target The checkout.
 * @param {string} toolingVersion The version the files on disk are at.
 * @returns {Promise<void>}
 * @throws {Error} When a tooling file or import/tooling.json has changes that are not committed, or when the checkout is on import/tooling-upgrade and no branch of origin holds its latest commit; the message gives the next action.
 */
async function refuseUnfinishedUpgrade(git, target, toolingVersion) {
  const { files } = parseToolingManifest(readFileSync(join(target, TOOLING_MANIFEST_FILE), "utf8"));
  const uncommitted = await git.run("status", "--porcelain", "--", TOOLING_MANIFEST_FILE, ...Object.keys(files ?? {}));
  if (uncommitted) {
    const count = uncommitted.split("\n").length;
    throw new Error(`The tooling files in the checkout are at ${toolingVersion}, but ${count} of them ${count === 1 ? "is" : "are"} not committed, so an earlier upgrade stopped before its commit and nothing was pushed. Set the changes aside with \`git -C "${target}" stash --include-untracked\`, switch to the newest default branch, then run upgrade again`);
  }
  if (await git.run("branch", "--show-current") !== UPGRADE_BRANCH) return;
  if (await git.run("branch", "--remotes", "--contains", "HEAD")) return;
  throw new Error(`The checkout is on ${UPGRADE_BRANCH}, and origin does not have its latest commit, so an earlier upgrade was not pushed. Switch to the newest default branch, then run upgrade again`);
}

/**
 * Records files as they are, so that a failed upgrade can put them back exactly, whether or not they were committed.
 * @param {string} target The checkout.
 * @param {string[]} paths Paths in it.
 * @returns {{path: string, content: Buffer|null, mode?: number}[]} Each file's bytes and mode; content is null for a file that does not exist.
 */
function recordFiles(target, paths) {
  return [...new Set(paths)].map((path) => {
    const file = join(target, path);
    return existsSync(file) ? { path, content: readFileSync(file), mode: statSync(file).mode } : { path, content: null };
  });
}

/**
 * Puts a checkout back as it was before an upgrade that could not be committed or pushed (issue 196), so that the next run plans the same upgrade instead of finding it on disk.
 * Steps:
 * 1. Go back to where the upgrade started: the starting branch or commit, or, when it started on import/tooling-upgrade, that branch's starting commit.
 * 2. Unstage the paths the upgrade staged.
 * 3. Write back the recorded files, and delete the ones that did not exist.
 * 4. Undo what the kit installer changed, which nothing recorded: a tracked file goes back to its committed content, and a new file is deleted.
 * @param {{git: import("../tooling/scripts/import/lib/git.mjs").Git, target: string, start: {branch: string, commit: string}, recorded: ReturnType<typeof recordFiles>, staged: string[], changed?: () => Promise<Set<string>>, before?: Set<string>}} input Git in the checkout; the checkout; where the upgrade started, with branch "" for a detached HEAD; the recorded files; the paths the upgrade staged; and, when the kit installer ran, how to list changed files and the files that were changed before it ran.
 * @returns {Promise<void>}
 * @throws {import("../tooling/scripts/import/lib/exec.mjs").CommandError} When git refuses a step.
 */
async function putBack({ git, target, start, recorded, staged, changed, before }) {
  if (start.branch === UPGRADE_BRANCH) await git.run("reset", "--quiet", "--soft", start.commit);
  else await git.run("checkout", "--quiet", ...(start.branch ? [start.branch] : ["--detach", start.commit]));
  const restored = recorded.map(({ path }) => path);
  await git.run("reset", "--quiet", "--", ...new Set([...restored, ...staged]));
  for (const { path, content, mode } of recorded) {
    const file = join(target, path);
    if (content === null) {
      rmSync(file, { force: true });
      continue;
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    chmodSync(file, mode);
  }
  if (!changed || !before) return;
  for (const path of [...(await changed())].filter((path) => !before.has(path) && !restored.includes(path))) {
    if (await git.run("ls-files", "--", path)) await git.run("checkout", "--quiet", "--", path);
    else rmSync(join(target, path), { force: true });
  }
}

/**
 * The upgrade command (B4, B37, B64): plans the upgrade, prints it with the files it will replace first (locally edited tooling files, then the group's own files at paths the tooling now ships), and unless dryRun applies it, commits it on import/tooling-upgrade and pushes that branch.
 * A path that import/tooling.json lists and that is not a tooling path is never deleted: the plan names it, and the upgrade takes it off the list, also when no tooling file changes (issue 200).
 * When the scope widens to full, it also installs the kit's source graph from --kit with the group namespace from confluence-import.json and the repository's browser URL (installKitSourceGraph, B32), and commits the files the kit installer changed.
 * The browser URL comes from --repo when given, otherwise from the checkout's origin remote.
 * With --add-repository it also adds the SourceRepository in that file to the group config, and commits the config. With --add-division it adds the division evidence in that file to the group config (B2), and with --add-confluence a Confluence export to a division group (B63); each commits the config. Without any of them, the config is never touched.
 * When the upgrade ships the reader's note and ontology.config.json does not ignore it, it adds READING.md to ignorePaths there and commits that file too.
 * An upgrade is pushed or it changes nothing (issue 196):
 * - Before it writes, it reads import/tooling-upgrade on origin (replaceableUpgradeBranch). A branch whose changes HEAD already holds, which an earlier merged upgrade leaves behind, is replaced by the push; any other is refused.
 * - When a step after the first write fails, it puts the checkout back as it was (putBack) and says so, so that the next run plans the same upgrade.
 * - It reports that nothing would change, or that the tooling is already at this version, only when the checkout holds no upgrade that was not committed or not pushed (refuseUnfinishedUpgrade).
 * @param {{checkout?: string, scope?: string, kit?: string, repo?: string, addRepository?: string, addDivision?: string, addConfluence?: string, tooling?: string, dryRun?: boolean}} args Parsed arguments; tooling, for acceptance only, is another folder to read the tooling from.
 * @param {{stdout?: {write(t: string): unknown}}} io Where the plan goes.
 * @returns {Promise<import("../tooling/scripts/import/lib/stage-report.mjs").StageReport>} The upgrade report.
 * @throws {Error} "--kit is required for the full scope" when the scope widens to full without --kit; with --add-repository, --add-division or --add-confluence, a file that cannot be read, settings that cannot be added, or a group config with uncommitted changes; replaceableUpgradeBranch's or refuseUnfinishedUpgrade's refusal; or "The upgrade was not pushed: <reason>" when the install of the kit, the commit or the push fails, with whether the checkout is back as it was.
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
  // The plan, locally edited files first, is printed before anything is written (B64). It is applied below, once origin is known to take the push.
  const plan = runUpgrade({ toolingRoot, target, scope, addition, division, confluence, toolingVersion, dryRun: true, stdout: io.stdout ?? process.stdout });
  const count = plan.add.length + plan.replace.length + plan.remove.length;
  const ignored = plan.ignore.join(", ");
  const report = (fields) => createStageReport({ stage: "Bootstrap upgrade", role: "operator", ...fields });
  const delisted = plan.notOwned.length ? `${plan.notOwned.length} path${plan.notOwned.length === 1 ? "" : "s"} that ${plan.notOwned.length === 1 ? "is not a tooling file" : "are not tooling files"}` : "";
  const nothingToDo = count === 0 && !plan.configText && !ignored && !delisted;
  if (nothingToDo) await refuseUnfinishedUpgrade(git, target, toolingVersion);
  if (dryRun) return report({ outcome: "succeeded", summary: `Dry run: ${count} tooling file${count === 1 ? "" : "s"} would change for the ${plan.scope} scope${plan.configText ? `, and ${ADDED[plan.adds]} would be added` : ""}${ignored ? `, and ${ignored} would be added to ignorePaths in ontology.config.json` : ""}${delisted ? `, and ${delisted} would be taken off the list in ${TOOLING_MANIFEST_FILE}` : ""}. Nothing was written.${from}`, nextAction: "Run upgrade again without --dry-run to apply it" });
  if (nothingToDo) return report({ outcome: "succeeded", summary: `The tooling is already at ${toolingVersion} for the ${plan.scope} scope.${from}` });
  const start = { branch: await git.run("branch", "--show-current"), commit: await git.run("rev-parse", "HEAD") };
  const leftover = await replaceableUpgradeBranch(git, target);
  const replaces = leftover !== null && !(await git.run("merge-base", "--is-ancestor", leftover, "HEAD").then(() => true, () => false));
  const written = [...plan.add, ...plan.replace, ...plan.remove, TOOLING_MANIFEST_FILE, ...(plan.configText ? [GROUP_CONFIG_FILE] : []), ...(ignored ? ["ontology.config.json"] : [])];
  const recorded = recordFiles(target, [...written, ...(widensToFull ? ["ontology.config.json"] : [])]);
  const changed = async () => new Set((await git.run("ls-files", "--modified", "--others", "--exclude-standard")).split("\n").filter(Boolean));
  const staged = [...written];
  let before;
  try {
    await git.run("checkout", "-B", UPGRADE_BRANCH);
    applyUpgrade({ plan, toolingRoot, target, toolingVersion });
    if (widensToFull) {
      before = await changed();
      const origin = repo ?? await git.run("remote", "get-url", "origin").catch(() => "");
      const { namespace } = parseGroupConfig(readFileSync(join(target, GROUP_CONFIG_FILE), "utf8"));
      await installKitSourceGraph({ target, kitCheckout: resolve(kit), namespace, repositoryUrl: repositoryBrowserUrl(origin) });
      staged.push("ontology.config.json", ...[...(await changed())].filter((path) => !before.has(path) && path !== "ontology.config.json"));
    }
    await git.run("add", "-A", "--", ...staged);
    await git.run("commit", "-m", `chore(import): upgrade confluence-import tooling to ${toolingVersion}`);
    await git.run("push", ...(leftover ? [`--force-with-lease=${UPGRADE_BRANCH}:${leftover}`] : []), "-u", "origin", UPGRADE_BRANCH);
  } catch (error) {
    const state = await putBack({ git, target, start, recorded, staged, changed, before }).then(
      () => `The checkout is back as it was, on ${start.branch || start.commit}. Put the cause right, then run upgrade again`,
      (failure) => `The checkout could not be put back as it was (${failure.message}), so it may be on ${UPGRADE_BRANCH} with the upgrade's files in it. Undo those changes, switch to the newest default branch, then run upgrade again`,
    );
    throw new Error(`The upgrade was not pushed: ${error.message}. ${state}`);
  }
  return report({
    outcome: "succeeded",
    summary: `Upgraded ${count} tooling file${count === 1 ? "" : "s"} to ${toolingVersion} for the ${plan.scope} scope, on ${UPGRADE_BRANCH}.${replaces ? ` The push replaced the ${UPGRADE_BRANCH} branch that an earlier upgrade left on origin; the checkout already held every change on it.` : ""}${plan.configText ? ` Added ${ADDED[plan.adds]}.` : ""}${ignored ? ` Added ${ignored} to ignorePaths in ontology.config.json.` : ""}${plan.configText || ignored ? " Every other setting is as it was." : ""}${delisted ? ` Took ${delisted} off the list in ${TOOLING_MANIFEST_FILE}.` : ""}${from}`,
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
 * @param {{stdout?: {write(t: string): unknown}, stderr?: {write(t: string): unknown}, env?: Record<string, string|undefined>}} [io] Where reports go, and where the reason goes when a command could not run; defaults to the process.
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
      report = (await preflight({ gh, inputs, defaultBranch: args.branch })).report;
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
    (io.stderr ?? process.stderr).write(`confluence-import: ${error.message}\n`);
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
