// tooling/scripts/import/division/publish.mjs
// A division export from start to pull request (C24, ADR 0016, ADR 0018). Everything that can refuse runs before anything
// leaves the member's machine, and a run that stops leaves the checkout as it was.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { checkExtract, mergedManifestReader, secretProblems } from "../gate/extract-checks.mjs";
import { loadPhaseIssues, phaseStatus } from "../gate/tracking.mjs";
import { canonicalJson } from "../lib/canonical-json.mjs";
import { scanText } from "../lib/content-scanner.mjs";
import { DIVISION_EXPORT_BRANCH, DIVISION_TRAILER, NODE_INDEX_PATH, hasDivisionTrailer, renderNodeIndex } from "../lib/division-evidence.mjs";
import { REVIEW_PATH, emptyReview, noteProblem, parseReview, renderReview } from "../lib/division-review.mjs";
import { extractAtRevision, layoutPages, loadExtract, renderExtract } from "../lib/extract-store.mjs";
import { prFingerprint } from "../lib/fingerprint.mjs";
import { createGit } from "../lib/git.mjs";
import { GROUP_CONFIG_FILE, divisionWarnings } from "../lib/group-config.mjs";
import { EXTRACT_FOLDER, REPOSITORY_MANIFEST_PATH } from "../lib/repository-manifest.mjs";
import { displayField } from "../lib/safe-text.mjs";
import { hostOf, sourceWebUrl } from "../lib/source-links.mjs";
import { createStageReport } from "../lib/stage-report.mjs";
import { mapSource } from "./mapper.mjs";
import { CORRECTION_HINT, historyWarning, noReasonWarnings, pinMovedWarnings, renderDivisionPrBody, staleWarning, withdrawnWarning } from "./pr-body.mjs";
import { divisionAddress, localDivisionAddress, readProjection } from "./reader.mjs";
import { DIVISION_STAGE, DivisionError, refusalReport } from "./report.mjs";
import { readersDecision, sourceVisibility } from "./visibility.mjs";
import { applyReviewChange } from "./review.mjs";

/** What the stage report says in local mode instead of the visibility check (B9). */
export const VISIBILITY_SKIPPED = "Local mode: the visibility check of the group, the division and the source was skipped, because GitHub is not read.";

/** Runs an action, and turns any failure into a DivisionError with the command's own words. */
async function attempt(failure, action) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof DivisionError) throw error;
    throw new DivisionError(failure);
  }
}

/** The files of a map, read as an extract. */
const filesOf = (files) => ({
  list: async () => [...files.keys()].filter((path) => path.startsWith(`${EXTRACT_FOLDER}/`)),
  read: async (path) => files.get(path) ?? null,
});

/** The group config with the new DivisionPin: the run's repository and source id, and the commit read. */
function pinnedConfig(baseText, read, { repository, sourceId }) {
  const base = JSON.parse(baseText);
  return canonicalJson({ ...base, divisionEvidence: { ...base.divisionEvidence, repository, sourceId, commit: read.commit, committedAt: read.committedAt } });
}

/** Whether two texts of one file say the same; JSON files are compared as canonical JSON. */
function sameContent(path, before, after) {
  if (before === null) return false;
  if (!path.endsWith(".json")) return before === after;
  try {
    return canonicalJson(JSON.parse(before)) === canonicalJson(JSON.parse(after));
  } catch {
    return before === after;
  }
}

/**
 * The files a run must commit (B35): none of the extract's when the mapper found it unchanged, and no other file whose content the default branch already holds. JSON files are compared as canonical JSON.
 * @param {{files: Map<string, string>, unchanged: boolean, baseText: (path: string) => Promise<string|null>}} input Every file the run wrote, by path; whether the extract is as published; and a reader of the default branch.
 * @returns {Promise<Map<string, string>>} The files that differ, in the same order.
 */
export async function filesToPublish({ files, unchanged, baseText }) {
  const result = new Map();
  for (const [path, text] of files) {
    const skip = path.startsWith(`${EXTRACT_FOLDER}/`) ? unchanged : sameContent(path, await baseText(path), text);
    if (!skip) result.set(path, text);
  }
  return result;
}

/** Commits the files in a temporary worktree on base, and returns the commit. */
async function commitFiles({ git, folder, base, files, message }) {
  const inWorktree = (...args) => git.run("-C", folder, ...args);
  const extract = [...files.keys()].some((path) => path.startsWith(`${EXTRACT_FOLDER}/`));
  await git.run("worktree", "add", "--quiet", "--detach", folder, base);
  if (extract) rmSync(join(folder, EXTRACT_FOLDER), { recursive: true, force: true });
  for (const [path, text] of files) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  const others = [...files.keys()].filter((path) => !path.startsWith(`${EXTRACT_FOLDER}/`));
  await inWorktree("add", "--force", "--all", "--", ...(extract ? [EXTRACT_FOLDER] : []), ...others);
  await inWorktree("commit", "--quiet", "-m", message);
  return inWorktree("rev-parse", "HEAD");
}

/** The commits on head and not on base that do not carry the command's trailer (B58), oldest first. */
async function foreignCommits({ git, base, head }) {
  const listed = (await git.run("rev-list", "--reverse", `${base}..${head}`)).split("\n").filter(Boolean);
  const foreign = [];
  for (const commit of listed) if (!hasDivisionTrailer(await git.run("log", "-1", "--format=%B", commit))) foreign.push(commit);
  return foreign;
}

/** The review record at a revision: emptyReview() when the file is not there, and a ReviewError when it is not exactly version 1 or 2. */
async function reviewAt(git, revision) {
  const text = await git.show(revision, REVIEW_PATH);
  return text === null ? emptyReview() : parseReview(text);
}

/** Who the reviewers can ask about the member's decision when nobody else is named (B65): the GitHub account gh is signed in with, or the Git user name in local mode; null when it cannot be read. */
async function memberAccount({ gh, git }) {
  const name = await (gh ? gh.api("user").then((user) => user?.login) : git.run("config", "user.name")).catch(() => null);
  return typeof name === "string" && name.trim() ? name.trim() : null;
}

/** In local mode, the branch the export is made from: the checkout's current branch, or, when that is the export branch itself, main (master when only that exists). */
async function localBranch(git) {
  const current = await git.run("rev-parse", "--abbrev-ref", "HEAD").catch(() => "main");
  if (current !== DIVISION_EXPORT_BRANCH) return current;
  const exists = (name) => git.run("rev-parse", "--verify", "--quiet", `refs/heads/${name}`).then(() => true, () => false);
  return !(await exists("main")) && (await exists("master")) ? "master" : "main";
}

/** In local mode, the export branch when it holds an export that base does not contain yet, or null. */
async function localPending(git, base) {
  const branch = `refs/heads/${DIVISION_EXPORT_BRANCH}`;
  const holds = (...args) => git.run(...args).then(() => true, () => false);
  if (!await holds("rev-parse", "--verify", "--quiet", branch)) return null;
  return await holds("merge-base", "--is-ancestor", branch, base) ? null : branch;
}

/**
 * What a run builds on: the owner team's decisions and the DivisionPin that hold now. With an export still under review they are that export's, because the run replaces its branch and would lose them otherwise (B58). The checkout's own files are not used, because they may be behind the default branch.
 * @param {{git: import("../lib/git.mjs").Git, base: string, pending: string|null, name: string}} input The checkout's git, the default branch, the revision of the export under review or null, and what to call that export in a message.
 * @returns {Promise<{approved: import("../lib/division-review.mjs").DivisionReview, review: import("../lib/division-review.mjs").DivisionReview, pin: Partial<import("../lib/group-config.mjs").DivisionEvidenceSettings>} | {refused: string}>} The default branch's record, the record to add to, and the pin; or why the two records cannot be told apart.
 * @throws {import("../lib/division-review.mjs").ReviewError} When a record is not exactly version 1 or 2.
 */
async function startingPoint({ git, base, pending, name }) {
  const approved = await reviewAt(git, base);
  const pinAt = async (revision) => JSON.parse(await git.show(revision, GROUP_CONFIG_FILE)).divisionEvidence ?? {};
  if (!pending) return { approved, review: approved, pin: await pinAt(base) };
  const review = await reviewAt(git, pending);
  const same = (a, b) => renderReview(a) === renderReview(b);
  if (!same(approved, review) && !same(approved, await reviewAt(git, await git.run("merge-base", base, pending)))) {
    return { refused: `${REVIEW_PATH} changed on the default branch after ${name} was made, so going on could lose a decision. Nothing was written.` };
  }
  return { approved, review, pin: await pinAt(pending) };
}

/**
 * Runs an export end to end (C24): fetch the default branch; find an open Export pull request from DIVISION_EXPORT_BRANCH and go on only when every commit on it carries the trailer or its head is the one named (B58); read the published extract and the projection (C25); decide the readers (B59), recording a new readers approval in the review record; map (C26); check the result with the gate's own checks; commit the extract, the node index, the review record and the DivisionPin with the trailer in a temporary worktree on the default branch; push DIVISION_EXPORT_BRANCH; then open the pull request, or update the open one's body. Nothing is written or pushed when anything before the push fails. The run starts from the review record of the export under review when there is one, and otherwise from the default branch's, so an earlier decision stays in the pull request; naming the head with replace starts from the default branch again. A change from a subcommand is applied to that record after the published extract is read (B64, B66), and reads the division at the commit the same revision pins unless ref names another. The push is refused when the branch moved after it was read. The body closes the Export sub-issue only in a division group (B53).
 * In local mode gh is null: the default branch is the checkout's current branch, whatever its name, nothing is fetched or pushed, no tracking issue or pull request is read, the readers decision is replaced by VISIBILITY_SKIPPED, and the commit goes to the local branch import/division-export, which the stage report names for inspection with the file that holds the pull request body it would have, where Git keeps the checkout's own files (B9).
 * Whether the division history went back or sideways is told against the default branch's DivisionPin, never the checkout's, which may be behind (B57). An open pull request that is updated gets the new title as well as the new body.
 * @param {{cwd: string, env: Record<string, string|undefined>, gh: import("../lib/gh.mjs").Gh, config: import("../lib/group-config.mjs").GroupConfig, visibility: {group: string, division: string}, ref: string|null, readersApproved: string|null, replace: string|null, change?: import("./review.mjs").ReviewChange|null, local?: boolean, now?: () => Date}} input The checkout, the environment, the group repository's wrapper, the config, what compareVisibility found, the commit the member named, a new readers approval reference, the head commit of an open Export pull request that may be replaced, a change from a subcommand, or null (default null), whether to run in local mode (default false), and the clock, read once for the date of a decision (B65).
 * @returns {Promise<import("../lib/stage-report.mjs").StageReport>} Succeeded with the pull request's address, or failed with why.
 * @throws {import("../lib/division-review.mjs").ReviewError} When a review record it starts from is not exactly version 1 or 2.
 * @throws {DivisionError} When Git or GitHub fails.
 */
export async function exportDivision({ cwd, env, gh, config, visibility, ref, readersApproved, replace, change = null, local = false, now = () => new Date() }) {
  const git = createGit({ cwd });
  const { repository, sourceId } = config.divisionEvidence;
  // In local mode the checkout's own branch is the default branch, and GitHub is not read (B9).
  let base = "main", existing = null, defaultBranch = "main", pending = null, reviewedHead = null;
  if (local) base = defaultBranch = await localBranch(git);
  if (!local) {
    const info = await attempt("Could not read the group repository on GitHub. Check your sign-in with gh auth status.", () => gh.api(gh.repoPath("")));
    defaultBranch = info?.default_branch ?? "main";
    base = `origin/${defaultBranch}`;
    await attempt("Could not fetch the group repository's default branch. Check your access to it.", () => git.run("fetch", "--quiet", "origin", `+refs/heads/${defaultBranch}:refs/remotes/${base}`));

    const owner = gh.repo.split("/")[0];
    const open = await attempt("Could not read the group repository's pull requests.", () => gh.api(gh.repoPath(`/pulls?state=open&head=${owner}:${DIVISION_EXPORT_BRANCH}`)));
    existing = Array.isArray(open) && open.length ? open[0] : null;
    if (existing) {
      const branch = `refs/remotes/origin/${DIVISION_EXPORT_BRANCH}`;
      await attempt(`Could not fetch ${DIVISION_EXPORT_BRANCH} from the group repository.`, () => git.run("fetch", "--quiet", "origin", `+refs/heads/${DIVISION_EXPORT_BRANCH}:${branch}`));
      const head = await git.run("rev-parse", branch);
      const foreign = await foreignCommits({ git, base, head: branch });
      if (foreign.length && replace !== head) {
        return refusalReport(`Export pull request #${existing.number} has commits the export did not make (${foreign.map((commit) => commit.slice(0, 7)).join(", ")}), so it was left unchanged.`, {
          nextAction: `Merge or close pull request #${existing.number}, or run the command again with --replace ${head} to replace its branch, with every commit and decision on it, by a new export from ${defaultBranch}`,
        });
      }
      reviewedHead = head;
      if (replace !== head) pending = branch;
    }
  }

  if (local) pending = await localPending(git, base);
  const underReview = local ? `the local branch ${DIVISION_EXPORT_BRANCH}` : `Export pull request #${existing?.number}`;
  const start = await startingPoint({ git, base, pending, name: underReview });
  if (start.refused) {
    return refusalReport(start.refused, { nextAction: local ? `Merge ${DIVISION_EXPORT_BRANCH} into ${defaultBranch}, or delete it if the team no longer wants it, then run the command again` : `Merge or close pull request #${existing.number}, then run the command again` });
  }
  const { approved, review, pin } = start;
  if (change && pending && (pin.repository !== repository || pin.sourceId !== sourceId)) {
    const options = `--repository ${displayField(pin.repository)} --source-id ${displayField(pin.sourceId)}`;
    return refusalReport(`The export under review in ${underReview} reads another division repository or source id than this run, so it was left unchanged.`, {
      nextAction: `Run the command again with ${options}, or finish the review of ${underReview} first`,
    });
  }

  let approval = review.readersApproval;
  if (!local && readersApproved !== null) {
    const problem = noteProblem(readersApproved, "--readers-approved");
    if (problem) return refusalReport(`The readers approval cannot be recorded: ${problem}. Nothing was read.`);
    if (visibility.group !== "private") approval = { reference: readersApproved, visibility: visibility.group };
  }

  const baseConfig = await git.show(base, GROUP_CONFIG_FILE);
  const published = await attempt("The extract on the default branch cannot be read.", () => loadExtract(extractAtRevision(git, base)));
  let decided = review, decision = null;
  if (change) {
    const signed = ["correct", "exclude"].includes(change.kind);
    const applied = applyReviewChange({ review, published, change, account: signed ? await memberAccount({ gh, git }) : null, today: now().toISOString().slice(0, 10) });
    if (applied.refused) return refusalReport(applied.refused);
    ({ review: decided, summary: decision } = applied);
  }
  const recorded = { ...decided, readersApproval: approval };
  const origin = await git.run("remote", "get-url", "origin").catch(() => "");
  const address = local ? localDivisionAddress({ cwd, repository }) : divisionAddress({ origin, repository });
  const read = await readProjection({ address, ref: ref ?? (change ? pin.commit || null : null), sourceId, env, since: (JSON.parse(baseConfig).divisionEvidence ?? {}).commit || null });
  if (read.problem) return refusalReport(read.problem);

  let readers = local ? { refused: null, needsSource: false, warnings: [VISIBILITY_SKIPPED] } : readersDecision({ ...visibility, divisionName: repository, source: null, approval });
  if (!local && !readers.refused && readers.needsSource && read.source) {
    const source = await sourceVisibility({ gh, url: read.source.url, host: env.GH_HOST || "github.com" });
    readers = readersDecision({ ...visibility, divisionName: repository, source, approval });
  }
  if (readers.refused) return refusalReport(readers.refused);

  const mapped = mapSource({ pin: { repository, sourceId }, read, published, review: recorded });
  if (mapped.refused) return refusalReport(mapped.refused);

  const { manifest, facts, gaps, nodeIndex } = mapped;
  const confirmed = change?.kind === "confirm" ? facts.find(({ id }) => id === change.factId) : null;
  if (confirmed?.superseded) return refusalReport(`${confirmed.id} is superseded in this export (${confirmed.superseded.cause}: ${displayField(confirmed.superseded.reason)}), so it cannot be confirmed. Nothing was written.`);
  const web = sourceWebUrl(manifest.source.url, hostOf(origin) ?? "github.com");
  const files = renderExtract({ manifest, pages: layoutPages({ facts, gaps, source: manifest.source, web, previous: published }) });
  files.set(NODE_INDEX_PATH, renderNodeIndex(nodeIndex));
  files.set(GROUP_CONFIG_FILE, pinnedConfig(baseConfig, read, config.divisionEvidence));
  if (renderReview(recorded) !== renderReview(approved)) files.set(REVIEW_PATH, renderReview(recorded));
  const extract = await loadExtract(filesOf(files));
  const problems = [...await checkExtract({ extract, files, mergedManifests: mergedManifestReader(git, base), accounting: "division" }), ...secretProblems(files)];
  if (problems.length) return refusalReport("The extract does not pass the gate's own checks, so nothing was published.", { affected: problems, nextAction: "Report this to whoever maintains the import tooling." });

  const publishing = await filesToPublish({ files, unchanged: mapped.unchanged, baseText: (path) => git.show(base, path) });
  if (!publishing.size) {
    const undone = change && pending;
    const close = local ? `Delete the local branch ${DIVISION_EXPORT_BRANCH}` : `Close pull request #${existing?.number}`;
    return createStageReport({
      stage: DIVISION_STAGE, outcome: "succeeded",
      summary: `Nothing to publish: the projection at ${read.commit} gives what is already published about ${sourceId}, and the DivisionPin already names it.${undone ? ` ${underReview[0].toUpperCase()}${underReview.slice(1)} was left unchanged and still holds the earlier decision.` : ""}`,
      ...(undone ? { nextAction: `${close}, so that the earlier decision is not merged`, role: "owner team" } : existing ? { nextAction: `Export pull request #${existing.number} is still open. Close it if it is no longer wanted`, role: "owner team" } : {}),
    });
  }

  const warnings = [
    ...divisionWarnings(config),
    ...[historyWarning(read.history, read.commit)].filter(Boolean),
    ...pinMovedWarnings(JSON.parse(baseConfig).divisionEvidence ?? null, config.divisionEvidence),
    ...(mapped.notes.staleCommit ? [staleWarning(mapped.notes.staleCommit)] : []),
    ...(read.source.status === "not-published" ? [withdrawnWarning(read.source.reason)] : []),
    ...readers.warnings,
  ];
  const reported = [...warnings, ...noReasonWarnings(recorded, approved, 20)];
  const line = { repository, commit: read.commit, sourceId, sourceUrl: manifest.source.url, sourceCommit: manifest.source.commit };
  // Beside Confluence, the Confluence export completes the Export phase, so the tracking issues are not read (B53).
  const exportIssue = !local && config.exportSource === "division" ? (await attempt("Could not read the group's tracking issues.", () => loadPhaseIssues(gh))).Export ?? null : null;
  const closes = phaseStatus(exportIssue) === "open" ? exportIssue.number : null;
  const temporary = mkdtempSync(join(tmpdir(), "division-export-publish-"));
  const folder = join(temporary, "group");
  try {
    const message = `import(division-export): ${sourceId} at ${manifest.source.commit.slice(0, 7)} from ${repository}@${read.commit.slice(0, 7)}\n\n${DIVISION_TRAILER}: ${read.commit}`;
    const revision = await attempt("Could not commit the extract in a temporary folder. Nothing was pushed.", () => commitFiles({ git, folder, base, files: publishing, message }));
    const fingerprint = await attempt("Could not work out the pull request's fingerprint. Nothing was pushed.", () => prFingerprint({ cwd, base, head: revision }));
    const body = renderDivisionPrBody({ line, mapped, warnings, closes, fingerprint, review: recorded, approved });
    if (scanText(body).length) throw new DivisionError("A secret was suspected in the pull request body, so nothing was pushed.");
    const current = facts.filter(({ superseded }) => !superseded).length;
    const what = `${current} ${current === 1 ? "fact" : "facts"} and ${gaps.length} ${gaps.length === 1 ? "gap" : "gaps"} about ${sourceId} from ${repository} at ${read.commit}.`;
    const title = `Import: Division evidence for ${sourceId} at ${read.commit.slice(0, 7)}`;
    if (local) {
      // Git says where the checkout's own files are: in a linked worktree .git is a file, not a folder.
      const bodyPath = await attempt("Could not find where Git keeps this checkout's own files. Nothing was committed to a branch.", async () => {
        const path = await git.run("rev-parse", "--git-path", "division-export-body.md");
        writeFileSync(resolve(cwd, path), body);
        return path;
      });
      await attempt(`Could not create the local branch ${DIVISION_EXPORT_BRANCH}.`, () => git.run("branch", "--force", DIVISION_EXPORT_BRANCH, revision));
      return createStageReport({
        stage: DIVISION_STAGE, outcome: "succeeded",
        summary: [`Committed ${what} to the local branch ${DIVISION_EXPORT_BRANCH}. Nothing was pushed, and no pull request was opened.`, ...(decision ? [decision, ...(change.kind === "correct" ? [CORRECTION_HINT] : [])] : []), "Warnings:", ...reported].join(" "),
        outputs: [DIVISION_EXPORT_BRANCH, `${EXTRACT_FOLDER}/`, NODE_INDEX_PATH, displayField(bodyPath)],
        nextAction: `Inspect it with git diff ${defaultBranch}...${DIVISION_EXPORT_BRANCH}, and read the pull request body it would have in ${displayField(bodyPath)}`,
        role: "owner team",
      });
    }
    await attempt(`Could not push to ${DIVISION_EXPORT_BRANCH} in the group repository. Check that you may write to it${reviewedHead ? " and that nobody has pushed to it meanwhile" : ""}, then run the command again.`, () => git.run("push", "--quiet", reviewedHead ? `--force-with-lease=refs/heads/${DIVISION_EXPORT_BRANCH}:${reviewedHead}` : "--force", "origin", `${revision}:refs/heads/${DIVISION_EXPORT_BRANCH}`));
    let prUrl;
    if (existing) {
      await attempt(`Pushed ${DIVISION_EXPORT_BRANCH}, but could not update pull request #${existing.number}'s title and body. Run the same command again.`, () => gh.api(gh.repoPath(`/pulls/${existing.number}`), { method: "PATCH", body: { title, body } }));
      prUrl = existing.html_url ?? `pull request #${existing.number}`;
    } else {
      const bodyFile = join(temporary, "body.md");
      writeFileSync(bodyFile, body);
      prUrl = await attempt(`Pushed ${DIVISION_EXPORT_BRANCH}, but could not open its pull request. Run the same command again, which opens it.`, async () => (await gh.run([
        "pr", "create", "--repo", gh.repo, "--base", defaultBranch, "--head", DIVISION_EXPORT_BRANCH, "--title", title, "--body-file", bodyFile,
      ])).trim());
    }
    return createStageReport({
      stage: DIVISION_STAGE, outcome: "succeeded",
      summary: [existing ? `Updated Export pull request #${existing.number} with ${what}` : `Published ${what}`, ...(decision ? [decision, ...(change.kind === "correct" ? [CORRECTION_HINT] : [])] : []), ...(reported.length ? ["Warnings:", ...reported] : [])].join(" "),
      outputs: [prUrl, DIVISION_EXPORT_BRANCH, ...(publishing.has(REPOSITORY_MANIFEST_PATH) ? [`${EXTRACT_FOLDER}/`] : []), ...(publishing.has(NODE_INDEX_PATH) ? [NODE_INDEX_PATH] : [])],
      nextAction: "Review the pull request: read its Warnings section, check that the division line names the commit and source you meant, and that the group's readers may read this evidence. Then approve it",
      role: "owner team",
    });
  } finally {
    await git.run("worktree", "remove", "--force", folder).catch(() => {});
    rmSync(temporary, { recursive: true, force: true, maxRetries: 5 });
    await git.run("worktree", "prune").catch(() => {});
  }
}
