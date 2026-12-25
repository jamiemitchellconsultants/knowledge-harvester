// Publishing a finished run as the repository Export pull request (ADR 0009, ADR 0011). Everything that can refuse
// runs before anything leaves the member's machine.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { checkExtractChanges } from "../gate/extract-change-checks.mjs";
import { checkExtract, mergedManifestReader, withoutSecret } from "../gate/extract-checks.mjs";
import { loadPhaseIssues } from "../gate/tracking.mjs";
import { ARCHITECTURE_TOPICS } from "../lib/architecture-topics.mjs";
import { canonicalJson } from "../lib/canonical-json.mjs";
import { MANIFEST_PATH } from "../lib/confluence-manifest.mjs";
import { layoutPages, loadExtract, renderExtract } from "../lib/extract-store.mjs";
import { defaultExec } from "../lib/exec.mjs";
import { listChanges, removableFacts } from "../lib/extract-changes.mjs";
import { isClaim } from "../lib/extract-report.mjs";
import { PROGRESS_FILES, recordAt } from "../lib/extraction-records.mjs";
import { prFingerprint } from "../lib/fingerprint.mjs";
import { createGit } from "../lib/git.mjs";
import { GraphCarryError, carryGraph, graphCoversContent } from "../lib/graph-carrier.mjs";
import { CLAIMS_FILE, hasGraphKit, loadGraphKit } from "../lib/graph-kit.mjs";
import { GROUP_CONFIG_FILE, parseGroupConfig, repositoryKey, sourcesOf } from "../lib/group-config.mjs";
import { addedSecrets } from "../lib/published-text.mjs";
import { EXTRACT_FOLDER } from "../lib/repository-manifest.mjs";
import { displayField } from "../lib/safe-text.mjs";
import { hostOf, sourceWebUrl } from "../lib/source-links.mjs";
import { createStageReport } from "../lib/stage-report.mjs";
import { isRead } from "./batches.mjs";
import { HelperError } from "./cli-support.mjs";
import { unansweredTopics } from "./gaps.mjs";
import { REPOSITORY_EXPORT_BRANCH, fetchBranch, localBranchProblem, onExportBranch, publishedAt, restoreFromHead } from "./group-repository.mjs";
import { buildRepositoryManifest, factsInOrder } from "./manifest-builder.mjs";
import { issueToClose, renderRepositoryPrBody } from "./pr-body.mjs";
import { REPOSITORY_PROGRESS_FILE, saveRepositoryProgress } from "./progress.mjs";
import { commitGoneNote } from "./re-export.mjs";
import { returnClaims, returnTerms } from "./returned-terms.mjs";
import { kitParser } from "./start.mjs";
import { quoted } from "./wording.mjs";

/** @typedef {import("../lib/git.mjs").Git} Git A wrapper on the group checkout. */
/** @typedef {import("../lib/gh.mjs").Gh} Gh A wrapper on the group repository. */
/** @typedef {import("../lib/group-config.mjs").GroupConfig} GroupConfig The group settings. */
/** @typedef {import("../lib/stage-report.mjs").StageReport} StageReport What the stage reports. */
/** @typedef {import("./progress.mjs").RepositoryProgress} RepositoryProgress The saved export. */
/** @typedef {import("../lib/repository-manifest.mjs").RepositoryManifest} RepositoryManifest The published accounting. */

export { REPOSITORY_EXPORT_BRANCH };

/** Why a run cannot be published; caught by publishRepositoryExport. */
class Refusal extends Error {
  constructor(summary, { affected = [], nextAction }) {
    super(summary);
    this.fields = { affected, nextAction };
  }
}

// git's and gh's own messages can hold an address or a folder, so only these words are shown.
async function attempt(failure, action) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof HelperError || error instanceof Refusal) throw error;
    throw new HelperError(failure);
  }
}

/**
 * What must be finished before publishing (B20, B51): no open run; paths not read; a batch still open; facts offered and not decided; topics without an answer; failed paths.
 * @param {RepositoryProgress} progress The record.
 * @returns {string[]} One line for each; empty when the run can be published.
 */
export function unfinished(progress) {
  if (progress.run?.status !== "open") return ["No run is open"];
  const states = Object.values(progress.paths);
  const unread = states.filter((state) => !isRead(state)).length;
  const lines = [];
  if (unread) lines.push(`${unread} ${unread === 1 ? "path has" : "paths have"} not been read`);
  if (progress.batch.length) lines.push("A batch is open; offer what it supports, then run done");
  for (const { id, status } of factsInOrder(progress)) if (status === "offered") lines.push(`${id} is offered and not decided`);
  const topics = unansweredTopics(progress);
  if (topics.length) lines.push(`No answer yet for: ${topics.join(", ")}`);
  for (const { path, outcome, reason } of states) if (outcome === "failed") lines.push(`${displayField(path)} failed: ${displayField(reason)}`);
  return lines;
}

/**
 * The group config a pull request carries: the base's, with url, revision and paths as the run used them.
 * @param {string} baseText confluence-import.json on the default branch.
 * @param {NonNullable<RepositoryProgress["run"]>} run The run.
 * @returns {string} The text: the base's own when nothing differs, otherwise canonical JSON.
 */
export function configForRun(baseText, run) {
  const base = JSON.parse(baseText);
  const { url, revision, rules: paths } = run;
  const before = { ...base.repository, revision: base.repository?.revision || "HEAD" };
  if (repositoryKey({ repository: { url, revision, paths } }) === repositoryKey({ repository: before })) return baseText;
  return canonicalJson({ ...base, repository: { ...base.repository, url, revision, paths } });
}

/** The record with each superseded fact's replacements: those it had, and the accepted facts that name it (B35, B61). */
function withReplacements(progress) {
  const facts = structuredClone(progress.facts);
  for (const { id, replaces } of factsInOrder(progress)) {
    for (const old of replaces) {
      const { superseded } = facts[old] ?? {};
      if (!superseded) continue;
      superseded.replacements = [...new Set([...superseded.replacements, id])].sort((a, b) => a.slice(1) - b.slice(1));
    }
  }
  return { ...progress, facts };
}

/** The record without the superseded facts that nothing rests on any more (B36). */
function withoutRemovable(progress, previous, progresses) {
  const gone = new Set(previous ? removableFacts({ before: previous, progresses }) : []);
  return { ...progress, facts: Object.fromEntries(Object.entries(progress.facts).filter(([id]) => !gone.has(id))) };
}

/** The extract a pull request from the run holds, laid out from the published one when there is one, with its change list (ADR 0014). */
function buildExtract({ progress, web, previous }) {
  const facts = factsInOrder(progress).map(({ id, topic, statement, citations, reference, confirmation, superseded }) => ({ id, topic, statement, citations, reference, confirmation, superseded }));
  const gaps = ARCHITECTURE_TOPICS.flatMap(({ id }) => progress.gaps[id] ?? []);
  const changes = listChanges(previous, { facts: new Map(facts.map((fact) => [fact.id, fact])), gaps: new Map(gaps.map((gap) => [gap.topic, gap])) });
  const manifest = buildRepositoryManifest({ progress, changes });
  return { facts, gaps, manifest, files: renderExtract({ manifest, pages: layoutPages({ facts, gaps, source: manifest.source, web, previous }) }) };
}

/**
 * Whether a finished run has nothing to publish (B39, ADR 0014): its change list holds only removals, its rules are the published ones, no path was added, changed, renamed or removed, no path's outcome or reason differs, and the recorded disagreements are the same. A new commit, newer rule versions and new last-changed dates do not count, and neither does another name for the revision.
 * @param {{before: RepositoryManifest, after: RepositoryManifest}} input Both manifests.
 * @returns {boolean} True when nothing should be published.
 */
export function nothingToPublish({ before, after }) {
  const shown = ({ rules, paths, disagreements }) => canonicalJson({ rules, disagreements, paths: paths.map(({ path, outcome, reason, contentId }) => [path, outcome, reason, contentId]) });
  return after.changes.every(({ change }) => change === "removed") && after.paths.every(({ renamedFrom }) => renamedFrom === null) && shown(before) === shown(after);
}

/**
 * Decides what to do about an open repository Export pull request (B41).
 * @param {{openPr: {number: number, headSha: string}|null, replace: string|null}} input The pull request, and the head commit the team named with --replace.
 * @returns {{action: "open"} | {action: "replace", number: number, headSha: string} | {action: "refuse", reason: string}} As decidePublish does for the Confluence export.
 */
export function decideRepositoryPublish({ openPr, replace }) {
  if (!openPr) return { action: "open" };
  const { number, headSha } = openPr;
  if (replace === headSha) return { action: "replace", number, headSha };
  const why = replace === null ? "" : ` ${quoted(replace)} is not its head commit, so it may have changed since you looked.`;
  return { action: "refuse", reason: `Export pull request #${number} is open, and it was left unchanged.${why} Its head commit is ${headSha}.` };
}

/**
 * The open pull request from REPOSITORY_EXPORT_BRANCH.
 * @param {Gh} gh The wrapper.
 * @returns {Promise<{number: number, headSha: string, url: string}|null>} The pull request, or null.
 * @throws {HelperError} When GitHub cannot be read.
 */
export async function findOpenRepositoryPr(gh) {
  const pulls = await attempt("Could not read the group repository's pull requests. Check your GitHub sign-in with gh auth status.", () => gh.api(gh.repoPath(`/pulls?state=open&head=${gh.repo.split("/")[0]}:${REPOSITORY_EXPORT_BRANCH}`)));
  const pr = Array.isArray(pulls) ? pulls[0] : null;
  return pr ? { number: pr.number, headSha: pr.head.sha, url: pr.html_url } : null;
}

const filesOf = (files) => ({ list: async () => [...files.keys()].filter((path) => path.startsWith(`${EXTRACT_FOLDER}/`)), read: async (path) => files.get(path) });

/** What the gate would say about the files. */
async function gateProblems({ files, mergedManifests, before, progresses }) {
  try {
    const extract = await loadExtract(filesOf(files));
    // The Vocabulary and Graph records are checked apart, for what this export adds to them.
    const checked = await checkExtract({ extract, files: new Map([...files].filter(([path]) => !Object.values(PROGRESS_FILES).includes(path))), mergedManifests });
    return [...checked, ...checkExtractChanges({ before, after: extract, progresses }).map(withoutSecret)];
  } catch (error) {
    return [withoutSecret(error.message)];
  }
}

// What an earlier round published is not this export's to change, so only what it adds there can stop it.
function refuseSecrets(files, { where, before = new Map() } = {}) {
  const found = addedSecrets(files, before);
  if (!found.length) return;
  throw new Refusal("A secret is suspected in what would be published, so nothing was. The value is not shown.", {
    affected: found.map(({ path, rule }) => `a secret is suspected (${rule}) in ${where ?? displayField(path)}`),
    nextAction: "Take the value out of the text named, for example by rewording or dropping the fact, then publish again",
  });
}

/** The Turtle of the published vocabulary, at the place that the kit's config names, or null. */
async function vocabularyTurtle(git, base) {
  let path = "docs/ontology.md";
  try {
    path = JSON.parse(await git.show(base, "ontology.config.json")).ontologyPath ?? path;
  } catch {
    // Without a config that can be read, the kit's default place is left.
  }
  return git.show(base, path.replace(/\.md$/, ".ttl"));
}

/** What the group's default branch, or in local mode the current one, holds that the export depends on. */
async function readBase({ git, gh, base, run }) {
  const { extract: previous, tree } = await publishedAt(git, base);
  if (tree !== (run.previousExtract ?? null)) {
    if (!gh) throw new Refusal("This branch does not hold the export that the run began from, so nothing was published.", { nextAction: "Check out the branch that the run was started on and publish there, or run abandon and start again here" });
    throw new Refusal("Another export was approved after this run began, so publishing this one would undo part of it.", { nextAction: "Run abandon, update this checkout, and start again from the export that is approved now" });
  }
  const configText = await git.show(base, GROUP_CONFIG_FILE);
  let config = null;
  try {
    config = parseGroupConfig(configText ?? "");
  } catch {
    // Named below, like a config without the source.
  }
  if (!config || !sourcesOf(config).includes("repository")) {
    throw new Refusal(`${GROUP_CONFIG_FILE} on ${gh ? "the default branch" : "this branch, as it is committed,"} does not name a source repository, so its gate would refuse this export.`, {
      nextAction: !gh ? "Commit the group's repository settings first, then publish again" : "Merge the group's repository settings first, with the confluence-import bootstrap or upgrade, then publish again",
    });
  }
  const confluenceExported = (await git.show(base, MANIFEST_PATH)) !== null;
  const closes = gh ? issueToClose({ exportSource: config.exportSource, exportIssue: (await loadPhaseIssues(gh)).Export ?? null, confluenceExported }) : null;
  const record = (phase) => recordAt(git, base, phase).catch((error) => { throw new HelperError(`${error.message}. Nothing was published.`); });
  const vocabulary = { record: await record("Vocabulary"), recordText: (await git.show(base, PROGRESS_FILES.Vocabulary)) ?? "", ttlText: await vocabularyTurtle(git, base), namespace: config.namespace };
  const graph = { record: await record("Graph"), recordText: (await git.show(base, PROGRESS_FILES.Graph)) ?? "" };
  return { previous, progresses: [vocabulary.record, graph.record], graph, vocabulary, configText, closes };
}

/** The record as it is published: nothing is open, and what only a run needs is left out. */
function publishedRecord(progress) {
  const facts = Object.fromEntries(Object.entries(progress.facts).map(([id, { publishedCitations, ...fact }]) => [id, fact]));
  return { ...progress, facts, batch: [], run: { ...progress.run, status: "published" } };
}

/**
 * Commits the run's files on the default branch, or on the pull request's head when that is to be replaced (B41). The result holds the default branch and the files, whatever the replaced revision changed. When the default branch moved on since, the commit also merges it, so that the pull request shows only this export.
 */
async function commitRun({ git, folder, base, files, run, replaces }) {
  const inWorktree = (...args) => git.run("-C", folder, ...args);
  await git.run("worktree", "add", "--quiet", "--detach", folder, replaces ?? base);
  if (replaces) {
    const contained = await git.run("merge-base", "--is-ancestor", base, replaces).then(() => true, () => false);
    if (!contained) await inWorktree("merge", "--quiet", "--no-commit", "--no-ff", "--strategy=ours", base);
    await inWorktree("read-tree", "-u", "--reset", base);
  }
  rmSync(join(folder, EXTRACT_FOLDER), { recursive: true, force: true });
  for (const [path, text] of files) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  await inWorktree("add", "--force", "--all", "--", EXTRACT_FOLDER, ...[...files.keys()].filter((path) => !path.startsWith(`${EXTRACT_FOLDER}/`)));
  // After a publish that stopped between the push and the pull request's body, the head already holds these files.
  if (replaces && (await inWorktree("write-tree")) === (await git.run("rev-parse", `${replaces}^{tree}`))) return replaces;
  await inWorktree("commit", "--quiet", "-m", `import(repository-export): ${run.kind} at ${run.commit.slice(0, 7)}`, ...(replaces ? ["-m", `Replaces-Export: ${replaces}`] : []));
  return inWorktree("rev-parse", "HEAD");
}

/**
 * Keeps a published graph's records in step with the committed extract (ADR 0014, B66), in two commits as import-graph makes them: the graph's source, then the view that the kit renders from it. The kit's own checks run before each, with the folder's own scripts.
 * It renders from the folder's HEAD: the commit that the published view was made from may be gone from the default branch's history after a squash merge.
 * @returns {Promise<string|null>} The new revision, or null when the group has no graph to carry.
 */
async function carryPublishedGraph({ folder, base, files, claims }) {
  const git = createGit({ cwd: folder });
  const kit = hasGraphKit(folder) ? await loadGraphKit(folder) : null;
  if (!graphCoversContent({ cwd: folder, kit })) return null;
  const refuse = (summary, affected) => new Refusal(`${summary}, so nothing was pushed.`, {
    affected: affected.map(withoutSecret),
    nextAction: "If only pages of this export are named, report it to whoever maintains the import tooling. Otherwise put the graph right on the default branch first. Your progress is kept, so publish again afterwards",
  });
  const node = async (...args) => {
    const { code, stderr } = await defaultExec("node", args, { cwd: folder });
    if (code !== 0) throw refuse("The published graph does not pass the ontology kit's own check with this export", [`node ${args.join(" ")}`, ...stderr.split("\n").map((line) => line.trim()).filter(Boolean)]);
  };
  const changed = [...files.keys()].filter((path) => path.startsWith(`${EXTRACT_FOLDER}/`));
  const deleted = (await git.run("diff", "--name-only", "--no-renames", "--diff-filter=D", "-z", base, "HEAD", "--", EXTRACT_FOLDER)).split("\0").filter(Boolean);
  const written = await carryGraph({ cwd: folder, git, kit, changed, deleted, claims }).catch((error) => {
    throw error instanceof GraphCarryError ? refuse("The published graph's records cannot be brought into step with this export", [error.message]) : error;
  });
  const root = dirname(written.find((path) => path.endsWith(`/${CLAIMS_FILE}`)));
  await git.run("add", "--", ...written);
  await node("scripts/check-source-graph.mjs", "--staged", "--base", await git.run("merge-base", "HEAD", base));
  await git.run("commit", "--quiet", "-m", "import(graph): evidence records for the repository export");
  await node("scripts/render-source-graph.mjs", "--source-rev", "HEAD");
  await git.run("add", "--all", "--", root);
  await node("scripts/render-source-graph.mjs", "--check", "--staged");
  await git.run("commit", "--quiet", "-m", "import(graph): generated source graph view");
  return git.run("rev-parse", "HEAD");
}

/** Whether the checkout's group config differs from its HEAD's in nothing but the repository settings, which the pull request carries. */
async function onlyRepositorySettingsDiffer({ cwd, git }) {
  const others = (text) => {
    const { repository, ...rest } = JSON.parse(text);
    return canonicalJson(rest);
  };
  try {
    return others(readFileSync(join(cwd, GROUP_CONFIG_FILE), "utf8")) === others(await git.show("HEAD", GROUP_CONFIG_FILE));
  } catch {
    return false;
  }
}

/** Ends a run that found nothing to publish (B39). */
async function endRun({ cwd, config, run, previous, openPr }) {
  await restoreFromHead(cwd, REPOSITORY_PROGRESS_FILE);
  const { commit, revision } = previous.manifest.source;
  return {
    published: false, ended: true,
    report: createStageReport({
      stage: "Repository export", outcome: "succeeded",
      summary: `Nothing to publish. No selected path and no fact differs between the approved commit ${commit} and ${run.commit}, so the run has ended and nothing was changed.`,
      affected: [
        ...(run.earlierCommitGone ? [commitGoneNote(commit)] : []),
        ...(openPr ? [`Pull request #${openPr.number} was left as it is. Close it if the team no longer wants it`] : []),
        ...(config.repository.revision === revision ? [] : [`The other revision in this checkout's ${GROUP_CONFIG_FILE} was kept. The next export that changes something takes it along`]),
      ],
      role: "owner team",
    }),
  };
}

/** Puts the new revision on the open pull request, whose branch holds it already. */
async function updatePullRequest({ gh, openPr, title, body, revision }) {
  await attempt(`Pushed ${revision} to ${REPOSITORY_EXPORT_BRANCH}, but could not update pull request #${openPr.number}, whose text still describes the earlier revision. Your progress is kept, so publish again with --replace ${revision}.`,
    () => gh.api(gh.repoPath(`/pulls/${openPr.number}`), { method: "PATCH", body: { title, body } }));
  return openPr.url;
}

function refuseUnfinished(record) {
  const left = unfinished(record);
  if (!left.length) return;
  const failed = left.some((line) => / failed: /.test(line));
  throw new Refusal("The run is not finished, so nothing was published.", {
    affected: left,
    nextAction: failed ? "Ask the source repository's owners to correct each failed path, then abandon this run and start one at the corrected commit. Path rules cannot leave out the source's InternalOntology" : "Finish each item, then publish again when the team says so",
  });
}

/** Puts back what a run changed in the member's checkout. Returns whether the group config could go back too, which a change of the member's own prevents. */
async function settleCheckout({ cwd, git }) {
  await restoreFromHead(cwd, REPOSITORY_PROGRESS_FILE);
  const carried = await onlyRepositorySettingsDiffer({ cwd, git });
  if (carried) await restoreFromHead(cwd, GROUP_CONFIG_FILE);
  return carried;
}

/**
 * Everything that is the same wherever the export goes: it builds and checks the extract, commits it in a temporary worktree on base, and hands the commit and the pull request's text to deliver before it puts the checkout back.
 * @returns {Promise<{ended: object} | {revision: string, delivered: any, summary: string, returned: import("../lib/evidence-carrier.mjs").ReturnedItem[], graphNote: string, affected: string[]}>} ended is the result of a run with nothing to publish. Otherwise the new commit, what deliver returned, what was published in words, the terms and claims that return, a note when a published graph was updated, and what the team should know.
 */
async function publishOn({ cwd, git, gh, config, progress: record, openReader, base, replaces = null, openPr = null, deliver }) {
  const { run } = record;
  const { previous, progresses, graph, vocabulary, configText, closes } = await attempt(gh ? "Could not read the group repository's default branch or its tracking issues." : "Could not read what this branch holds.", () => readBase({ git, gh, base, run }));

  const web = sourceWebUrl(run.url, hostOf(await git.run("remote", "get-url", "origin").catch(() => "")) ?? "github.com");
  const progress = withReplacements(withoutRemovable(record, previous, progresses));
  const { facts, gaps, manifest, files } = buildExtract({ progress, web, previous });
  if (previous && nothingToPublish({ before: previous.manifest, after: manifest })) return { ended: await endRun({ cwd, config, run, previous, openPr }) };
  files.set(REPOSITORY_PROGRESS_FILE, canonicalJson(publishedRecord(progress)));
  const runConfig = configForRun(configText, run);
  if (runConfig !== configText) files.set(GROUP_CONFIG_FILE, runConfig);
  const extract = await loadExtract(filesOf(files)).catch(() => null);
  // An extract that does not load is named by the checks below.
  const terms = extract && await returnTerms({ ...vocabulary, extract, previous: previous?.manifest ?? null, openReader, loadParser: () => kitParser(cwd) });
  if (terms?.changed) files.set(PROGRESS_FILES.Vocabulary, canonicalJson(terms.record));
  const claims = extract && returnClaims({ record: graph.record, extract });
  if (claims?.changed) files.set(PROGRESS_FILES.Graph, canonicalJson(claims.record));
  refuseSecrets(files, { before: new Map([[PROGRESS_FILES.Vocabulary, vocabulary.recordText], [PROGRESS_FILES.Graph, graph.recordText]]) });
  const problems = await gateProblems({ files, mergedManifests: mergedManifestReader(git, base), before: previous, progresses });
  if (problems.length) {
    throw new Refusal("The extract does not pass the gate's own checks, so nothing was published.", { affected: problems, nextAction: `Check whether ${REPOSITORY_PROGRESS_FILE} was edited by hand; if it was, run abandon and start again` });
  }

  const temporary = mkdtempSync(join(tmpdir(), "repository-export-publish-"));
  const folder = join(temporary, "group");
  let revision, carriedRevision, delivered;
  try {
    revision = await attempt("Could not commit the extract in a temporary folder. Nothing was pushed.", () => commitRun({ git, folder, base, files, run, replaces }));
    carriedRevision = await attempt("Could not update the published graph's records in a temporary folder. Nothing was pushed.", () => carryPublishedGraph({ folder, base, files, claims: Object.values(claims.record?.accepted ?? {}) }));
    revision = carriedRevision ?? revision;
    const fingerprint = await attempt("Could not work out the pull request's fingerprint. Nothing was pushed.", () => prFingerprint({ cwd, base, head: revision }));
    const body = renderRepositoryPrBody({ manifest, facts, gaps, investigationReference: config.investigationReference, closes, fingerprint, before: previous, returned: [...(terms?.waiting ?? []), ...(claims?.waiting ?? [])], graphCarried: carriedRevision !== null, earlierCommitGone: run.earlierCommitGone === true });
    refuseSecrets(new Map([["body.md", body]]), { where: "the pull request body" });
    delivered = await deliver({ revision, temporary, body, title: `Import: Export of the source repository at ${run.commit.slice(0, 7)}` });
  } finally {
    await git.run("worktree", "remove", "--force", folder).catch(() => {});
    rmSync(temporary, { recursive: true, force: true, maxRetries: 5 });
    await git.run("worktree", "prune").catch(() => {});
  }

  const carried = await settleCheckout({ cwd, git });
  const clashing = [];
  for (const phase of [...(terms.changed ? ["Vocabulary"] : []), ...(claims.changed ? ["Graph"] : [])]) {
    if ((await git.run("status", "--porcelain", "--", PROGRESS_FILES[phase]).catch(() => "")) !== "") clashing.push(phase);
  }
  const withheld = previous && manifest.changes.some(({ cause }) => cause === "withheld");
  const [when, place] = gh ? ["When this pull request has merged", "the pull request"] : [`When you check out ${REPOSITORY_EXPORT_BRANCH}`, "the commit"];
  const currentFacts = facts.filter(({ superseded }) => !superseded).length;
  return {
    revision, delivered, returned: [...terms.returned, ...claims.returned],
    // Superseded facts stay in the extract, and are not what the export publishes as facts: every other count leaves them out too.
    summary: `${currentFacts} ${currentFacts === 1 ? "fact" : "facts"} and ${gaps.length} ${gaps.length === 1 ? "gap" : "gaps"} from commit ${run.commit}`,
    graphNote: carriedRevision === null ? "" : " The published graph's records were updated to match; no claim changed.",
    affected: [
      ...(withheld ? ["A text was withheld. Its value is still in this repository's history, and may be in earlier pull requests, so tell the source repository's owners, without repeating it, to replace the secret"] : []),
      ...clashing.map((phase) => `${PROGRESS_FILES[phase]} in this checkout has work that is not published. ${when}, keep your version of the file: the next import-${phase.toLowerCase()} session finds what returned`),
      ...(carried ? [] : [`${GROUP_CONFIG_FILE} in this checkout has changes of yours besides the repository settings; they are kept, and are not in ${place}`]),
    ],
  };
}

/** What an export returned, in words for its report, and where the team decides it. */
function returnedSentences(returned, when = "") {
  const sentence = (items, start, script) => (items.length ? ` ${start}: ${items.map(({ name }) => displayField(name)).join(", ")}. The team decides them with ${script}${when}.` : "");
  return sentence(returned.filter((item) => !isClaim(item)), "Returned for review", "import-vocabulary") + sentence(returned.filter(isClaim), "Claims returned for review", "import-graph");
}

async function publish(input) {
  const { git, gh, config, progress: { run }, defaultBranch, replace = null } = input;
  refuseUnfinished(input.progress);
  const base = `origin/${defaultBranch}`;
  const openPr = await findOpenRepositoryPr(gh);
  const decision = decideRepositoryPublish({ openPr, replace });
  if (decision.action === "refuse") {
    throw new Refusal(decision.reason, { nextAction: `Finish the review of pull request #${openPr.number} (merge or close it), then publish again. Only when the team asks to replace the revision under review, run publish --replace ${openPr.headSha}` });
  }
  const replaces = decision.action === "replace" ? decision.headSha : null;
  if (replaces) {
    await attempt(`Could not fetch the revision under review, ${replaces}, from the group repository. Nothing was published.`, async () => {
      await fetchBranch(git, REPOSITORY_EXPORT_BRANCH);
      await git.run("cat-file", "-e", `${replaces}^{commit}`);
    });
  }
  await attempt("Could not fetch the group repository's default branch. Check your access to it.", () => fetchBranch(git, defaultBranch));

  async function deliver({ revision, temporary, title, body }) {
    // Without an open pull request, what an earlier run left on the branch is replaced. With one, a branch that moved meanwhile rejects the push.
    await attempt(`Could not push to ${REPOSITORY_EXPORT_BRANCH} in the group repository. Check that you may write to it${replaces ? " and that nobody has pushed to it meanwhile" : ""}, then publish again.`, () => git.run("push", "--quiet", ...(replaces ? [] : ["--force"]), "origin", `${revision}:refs/heads/${REPOSITORY_EXPORT_BRANCH}`));
    if (replaces) return updatePullRequest({ gh, openPr, title, body, revision });
    const bodyFile = join(temporary, "body.md");
    writeFileSync(bodyFile, body);
    return attempt(`Pushed ${REPOSITORY_EXPORT_BRANCH}, but could not open its pull request. Your progress is kept, so publish again.`, async () => (await gh.run([
      "pr", "create", "--repo", gh.repo, "--base", defaultBranch, "--head", REPOSITORY_EXPORT_BRANCH, "--title", title, "--body-file", bodyFile,
    ])).trim());
  }
  const result = await publishOn({ ...input, base, replaces, openPr, deliver });
  if (result.ended) return result.ended;
  const { revision, delivered: prUrl, summary, returned, graphNote, affected } = result;
  const awaitsConfluence = config.exportSource === "both" && (await git.show(base, MANIFEST_PATH)) === null;
  return {
    published: true, prUrl, revision,
    report: createStageReport({
      stage: "Repository export", outcome: "succeeded",
      summary: `Published ${summary}${replaces ? `, in place of the revision under review in pull request #${openPr.number}` : ""}.`
        + (awaitsConfluence ? " It leaves the Export sub-issue open, because the Confluence export is still to come." : "")
        + returnedSentences(returned, " once the pull request has merged") + graphNote,
      outputs: [prUrl, REPOSITORY_EXPORT_BRANCH, `${EXTRACT_FOLDER}/`], affected,
      nextAction: "Review the pull request, sample facts against the source, and approve it. A reviewer who samples facts needs read access to the source repository",
      role: "owner team",
    }),
  };
}

/** Moves the local branch to the new commit. When it is checked out, its files follow, unless that would overwrite a change of the member's own. */
async function moveLocalBranch({ cwd, git, record, revision, checkedOut }) {
  if (!checkedOut) {
    await attempt(`Could not move the local branch ${REPOSITORY_EXPORT_BRANCH}. Check that no other worktree has it checked out. Your progress is kept, so publish again.`, () => git.run("branch", "--quiet", "--force", "--no-track", REPOSITORY_EXPORT_BRANCH, revision));
    return;
  }
  const config = readFileSync(join(cwd, GROUP_CONFIG_FILE));
  await settleCheckout({ cwd, git });
  try {
    await git.run("merge", "--quiet", "--ff-only", revision);
  } catch {
    writeFileSync(join(cwd, GROUP_CONFIG_FILE), config);
    saveRepositoryProgress(cwd, record);
    throw new Refusal(`${REPOSITORY_EXPORT_BRANCH} is checked out here with changes of your own in files that the export writes, so it was left as it is.`, { nextAction: "Commit your changes or put them aside, then publish again. Your progress is kept" });
  }
}

async function publishLocally(input) {
  const { cwd, git, progress: record } = input;
  refuseUnfinished(record);
  const problem = await localBranchProblem(git);
  if (problem) throw new Refusal(`${problem.reason} Nothing was changed.`, { nextAction: problem.nextAction });
  const base = await attempt("Could not read this checkout's current commit.", () => git.run("rev-parse", "--verify", "HEAD^{commit}"));
  const checkedOut = await onExportBranch(git);
  const result = await publishOn({
    ...input, gh: null, base,
    async deliver({ revision, body }) {
      const bodyFile = resolve(cwd, await git.run("rev-parse", "--git-path", "repository-export-pr-body.md"));
      writeFileSync(bodyFile, body);
      await moveLocalBranch({ cwd, git, record, revision, checkedOut });
      return bodyFile;
    },
  });
  if (result.ended) return result.ended;
  const { revision, delivered: bodyFile, summary, returned, graphNote, affected } = result;
  return {
    published: true, revision, bodyFile,
    report: createStageReport({
      stage: "Repository export", outcome: "succeeded",
      summary: `Committed ${summary} on the local branch ${REPOSITORY_EXPORT_BRANCH}. Local mode: nothing was pushed and no pull request was opened. The result is for inspection and is not approved.`
        + returnedSentences(returned) + graphNote,
      outputs: [REPOSITORY_EXPORT_BRANCH, `${EXTRACT_FOLDER}/`, `The text that the pull request would have had: ${bodyFile}`], affected,
      nextAction: checkedOut ? `Look at the pages in ${EXTRACT_FOLDER}/. This checkout is on the branch already, so import-vocabulary can go on from here`
        : `Look at the pages on that branch. Before import-vocabulary, run git checkout ${REPOSITORY_EXPORT_BRANCH}`,
      role: "owner team",
    }),
  };
}

/** Turns a refusal into a failed report. */
async function reported(action) {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { published: false, report: createStageReport({ stage: "Repository export", outcome: "failed", summary: error.message, ...error.fields, role: "owner team" }) };
  }
}

/**
 * Publishes a finished run (ADR 0009, B20, B21, B27, B28, B30):
 * 1. Refuse while anything is unfinished, while a repository Export pull request is open whose head commit replace does not name (B41), or when another export was approved since the run began. When there is nothing to publish (B39), end the run and say so.
 * 2. Leave out the superseded facts that nothing rests on any more (B36), build the manifest with its change list, and the pages, and check them with the gate's own functions.
 *    Carry the evidence of the published vocabulary and claims to the new extract, and return the terms and claims that a superseded fact affects, and the terms that a change in the source's ontology affects (B34, B35, B65).
 * 3. Scan every text that will be published, and the pull request body. A match refuses, naming the file and the rule.
 * 4. In a temporary worktree of the default branch, write content/_repository/, the progress file with the run marked published, the Vocabulary and Graph records when they changed, and the group config when its repository settings differ. Commit "import(repository-export): <kind> at <short commit>". When the group has a published graph that covers exported content, update its evidence and refresh records in a second commit and its rendered view in a third (B66). Refuse when the kit's own check fails.
 * 5. Push to REPOSITORY_EXPORT_BRANCH with --force, because no pull request is open from it, and open the Export pull request. To replace the revision under review, commit on that head with the trailer "Replaces-Export: <sha>" instead, push without --force, and update the pull request's title and body.
 * 6. Restore the progress file and the group config in the member's checkout to what its HEAD holds. A config with other changes is left as it is, and the report says so. The caller removes the clone.
 * @param {{cwd: string, git: Git, gh: Gh, config: GroupConfig, progress: RepositoryProgress, defaultBranch: string, openReader: () => Promise<import("./source-reader.mjs").SourceReader>, replace?: string|null}} input Context; replace is the head commit that the team named for replacement (default none); openReader opens the source at the run's commit, and is called only when a returned term needs the source's descriptions.
 * @returns {Promise<{published: boolean, ended?: true, prUrl?: string, revision?: string, report: StageReport}>} The result; not published when it was refused, with the reason in the report, or when there was nothing to publish, with ended set because the run is over.
 * @throws {HelperError} When git or GitHub fails. The message says what was done, and holds no address or folder.
 */
export async function publishRepositoryExport(input) {
  return reported(() => publish(input));
}

/**
 * Publishes in local mode (B11): the same checks, pages, manifest and graph records, committed on the local branch import/repository-export from the current branch. Nothing is pushed and no pull request is opened. The report says that the result is for inspection and is not approved, names the branch, and says how to check it out for import-vocabulary. It writes the pull request body it would have used under the repository's .git folder.
 * The published extract is the one at HEAD. The branch is created, or moved when HEAD contains it or it is checked out. One that holds an export which HEAD does not contain is left as it is, and the run is refused.
 * @param {{cwd: string, git: Git, config: GroupConfig, progress: RepositoryProgress, openReader: () => Promise<import("./source-reader.mjs").SourceReader>}} input As for publishRepositoryExport, with no GitHub, default branch or pull request.
 * @returns {Promise<{published: boolean, ended?: true, revision?: string, bodyFile?: string, report: StageReport}>} The result, as publishRepositoryExport gives it.
 */
export async function publishRepositoryExportLocally(input) {
  return reported(() => publishLocally(input));
}
