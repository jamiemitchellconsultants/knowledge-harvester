// Publishing the graph (C12, B30, ADR 0007, ADR 0008): the master list and the division's namespace are read at a
// pinned commit first, the kit's own check runs before anything is committed, and the Graph pull request carries the
// source commit first and the generated view second.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson } from "../lib/canonical-json.mjs";
import { DECISIONS_FILES } from "../lib/decision-files.mjs";
import { defaultExec } from "../lib/exec.mjs";
import { fingerprintLine, prFingerprint } from "../lib/fingerprint.mjs";
import { loadGraphKit } from "../lib/graph-kit.mjs";
import { APPROVAL_SCOPE_HEADING, GRAPH_APPROVAL_SCOPE, GRAPH_FACTS_NOTE } from "../lib/handoff-wording.mjs";
import {
  describeMasterListSource, loadDivisionNamespace as defaultLoadDivisionNamespace, loadMasterList as defaultLoadMasterList,
} from "../lib/master-list.mjs";
import { extractAtRevision, loadExtract } from "../lib/extract-store.mjs";
import { factSources } from "../lib/fact-evidence.mjs";
import { returnedSections } from "../lib/extract-report.mjs";
import { byReturnedId } from "../lib/evidence-carrier.mjs";
import { sourcesOf } from "../lib/group-config.mjs";
import { findOpenPhasePr, phaseBranchProblem } from "../lib/phase-branch.mjs";
import { secretsToPublish } from "../lib/published-text.mjs";
import { codeSpan, displayField } from "../lib/safe-text.mjs";
import { createStageReport } from "../lib/stage-report.mjs";
import { MANIFEST_PATH } from "../lib/confluence-manifest.mjs";
import { loadPhaseIssues, phaseMarker } from "../gate/tracking.mjs";
import { latestExportRevision } from "../extract/decisions.mjs";
import { committedView } from "../extract/graph-view.mjs";
import { PROGRESS_FILES, saveProgress } from "../extract/progress.mjs";
import { claimStatement, joinableTerms } from "./claims.mjs";
import { buildGraphDecisions } from "./decisions.mjs";
import { heldClaims } from "./held.mjs";
import { writeSourceGraph } from "./writer.mjs";

/** The branch the Graph pull request is opened from. */
export const GRAPH_BRANCH = "import/graph";

const SOURCE_COMMIT = "import(graph): accepted claims (source)";
const VIEW_COMMIT = "import(graph): generated source graph view";
const RETRY = "Check the primary division's relationships list, then run import-graph publish again";

/**
 * The group's vocabulary Turtle: the kit's ontologyPath with .ttl in place of .md.
 * @param {string} cwd The group checkout.
 * @returns {string} The text, or "" when there is none.
 */
export function readVocabularyTtl(cwd) {
  const config = join(cwd, "ontology.config.json");
  const ontologyPath = existsSync(config) ? JSON.parse(readFileSync(config, "utf8")).ontologyPath ?? "docs/ontology.md" : "docs/ontology.md";
  const ttl = join(cwd, ontologyPath.replace(/\.md$/, ".ttl"));
  return existsSync(ttl) ? readFileSync(ttl, "utf8") : "";
}

/** The graph root the kit renders its view under, read from ontology.config.json; the kit's default when unreadable. */
function graphRoot(cwd) {
  try {
    return JSON.parse(readFileSync(join(cwd, "ontology.config.json"), "utf8")).sourceGraph?.root ?? "docs/source-knowledge-graph";
  } catch {
    return "docs/source-knowledge-graph";
  }
}

// GitHub refuses a body of more than 65,536 characters.
const MOST_CHARACTERS = 65536;
// How many claims to list once the whole list does not fit with the sources of each.
const SHORTER = [Infinity, 400, 100];

/** The accepted claims, each with the lines of the source repository that its facts cite (B23). */
function claimLines(accepted, extract) {
  return accepted.map((claim) => {
    const sources = factSources(claim.citations, extract).map((each) => `${each.fact}: ${each.sources.map(codeSpan).join(", ")}`);
    return `- **${claim.id}** ${claimStatement(claim)} (${claim.decision?.confidence ?? "no"} confidence)${sources.length ? ` ${sources.join("; ")}` : ""}`;
  });
}

/**
 * The Graph pull request body: the phase marker, the closing line, the approval scope, the Export revision, the list the relationships were checked against, the accepted claims with the source lines of each fact they rest on (B23), the held claims with their reasons, each statement and reason as a code span (B56), the claims that went and those that still wait for review when there are any (B36), and the AI-Fingerprint footer. GRAPH_FACTS_NOTE follows the approval scope when a claim rests on a fact. When GitHub would refuse the body for its length, the sources go, then the last claims; the decisions file holds them all.
 * @param {{phaseIssue: number|null, exportRevision: string, masterList: import("../lib/master-list.mjs").MasterListSource, accepted: import("./claims.mjs").GraphClaimData[], held: ReturnType<typeof heldClaims>, fingerprint?: string, removed?: {name: string, reason: string}[], waiting?: import("../lib/evidence-carrier.mjs").ReturnedItem[], extract?: import("../lib/extract-store.mjs").ExtractData|null}} input Context; removed and waiting default to none, and so does extract, the approved repository export.
 * @returns {string} Markdown.
 */
export function renderGraphPrBody({ phaseIssue, exportRevision, masterList, accepted, held, fingerprint, removed = [], waiting = [], extract = null }) {
  // A held claim's relationship is on no list, and a deferred conflict's reason is the owner team's words.
  const heldLines = held.map((claim) => `- **${claim.claim}** ${codeSpan(claimStatement(claim))}: ${codeSpan(claim.reason)}`);
  const onFacts = accepted.some(({ citations }) => (citations ?? []).some(({ fact }) => fact));
  const bodyOf = (claims) => `${[
    phaseMarker("Graph"),
    ...(phaseIssue ? [`Closes #${phaseIssue}`] : []),
    `${APPROVAL_SCOPE_HEADING}\n\n${GRAPH_APPROVAL_SCOPE}${onFacts ? `\n\n${GRAPH_FACTS_NOTE}` : ""}`,
    `## Export revision\n\n\`${exportRevision.slice(0, 7)}\``,
    `## Relationships checked against\n\nRelationships were checked against ${describeMasterListSource(masterList)}.`,
    `## Accepted claims\n\n${claims.length ? claims.join("\n") : "None."}`,
    `## Held claims\n\n${heldLines.length ? heldLines.join("\n") : "None."}`,
    ...returnedSections({ phase: "Graph", removed, waiting }),
    ...(fingerprint ? [fingerprintLine(fingerprint)] : []),
  ].join("\n\n")}\n`;
  const whole = bodyOf(claimLines(accepted, extract));
  if (whole.length <= MOST_CHARACTERS) return whole;
  const named = claimLines(accepted, null);
  const shorter = SHORTER.map((most) => bodyOf([`The evidence for each claim is in ${DECISIONS_FILES.Graph}, because it would make this text too long.\n`, ...named.slice(0, most), ...(named.length > most ? [`- and ${named.length - most} more claims, in ${DECISIONS_FILES.Graph}`] : [])]));
  return shorter.find((body) => body.length <= MOST_CHARACTERS) ?? shorter.at(-1);
}

/** The claims that the published graph has and this one has not, with why the team let them go. */
async function removedClaims({ git, base, progress }) {
  const published = JSON.parse((await git.show(base, DECISIONS_FILES.Graph)) ?? "{}").decisions ?? [];
  return published.filter(({ claim }) => !progress?.accepted[claim]).map(({ claim, statement }) => ({ name: `${claim} ${statement}`, reason: progress?.dropped[claim]?.reason ?? "The record of this claim is gone." }));
}

/** Why the branch cannot take another round, with what to do about it, or null. */
async function roundProblem({ git, gh }) {
  const branch = await phaseBranchProblem({ git, branch: GRAPH_BRANCH, round: "graph" });
  if (branch) {
    return {
      summary: `${branch} Nothing was written.`,
      nextAction: `Check out ${GRAPH_BRANCH} and publish there, or merge it into this branch first; if its pull request has merged, delete the local branch with git branch -D ${GRAPH_BRANCH}`,
    };
  }
  const openPr = await findOpenPhasePr({ gh, branch: GRAPH_BRANCH });
  return openPr && {
    summary: `Graph pull request #${openPr.number} from ${GRAPH_BRANCH} is still open, so another round cannot be published yet. Nothing was written.`,
    nextAction: `Finish the review of pull request #${openPr.number} (merge or close it), then publish again`,
  };
}

/**
 * Publishes the graph as the kit requires (B30, ADR 0007, ADR 0008):
 * 1. Read the master list for config.divisions[0] (loadMasterList with tooling) and the division's namespace at the commit read. Stop with a failed report if either is unavailable, before anything is written.
 *    Stop too when the branch holds a round that HEAD does not contain, or a pull request from it is open, and in a group with a source repository when the checkout does not hold the approved export.
 * 2. On branch import/graph, which is created, or moved to HEAD for a later round, write the files (writeFiles) and stage them. In a group with a source repository, stop when they or the pull request body hold a new suspected secret (B28). Stop when a later round changes nothing.
 * 3. Run `node scripts/check-source-graph.mjs --staged --base <merge-base>`; stop with a failed report if it exits non-zero.
 * 4. Commit the source: "import(graph): accepted claims (source)".
 * 5. Run `node scripts/render-source-graph.mjs`, stage, run `node scripts/render-source-graph.mjs --check --staged`, and commit the view: "import(graph): generated source graph view".
 *    A later round renders from the commit of step 4: the one that the earlier view was made from may be gone after a squash merge.
 *    When either run fails, the commit of step 4 is taken back if this run made it, so that the report's "nothing was committed" is true; when it cannot be taken back, or an earlier run made it, the report says that the claims are committed on import/graph.
 * 6. Push, replacing what an earlier round left on the remote branch, and open the pull request.
 * @param {{cwd: string, git: import("../lib/git.mjs").Git, gh: import("../lib/gh.mjs").Gh, exec?: import("../lib/exec.mjs").Exec, config: import("../lib/group-config.mjs").GroupConfig, tooling: import("../lib/tooling-manifest.mjs").ToolingManifest|null, progress: object, defaultBranch: string, repoUrl: string, loadMasterList?: Function, loadDivisionNamespace?: Function, writeFiles?: (lists: {masterList: object, divisionNamespace: string}) => Promise<string[]>, fingerprint?: (input: {cwd: string, base: string, head: string}) => Promise<string>}} input Context. exec runs the kit scripts. The last four are injectable for tests: writeFiles defaults to writing the graph, the decisions and the progress and returns the paths to stage, and fingerprint defaults to prFingerprint from lib/fingerprint.mjs.
 * @returns {Promise<{published: boolean, prUrl?: string, report: import("../lib/stage-report.mjs").StageReport}>} The result.
 * @throws {Error} When git or gh fails outside the kit checks, or the default writer refuses (for example, the Export has not merged).
 */
export async function publishGraph({
  cwd, git, gh, exec = defaultExec, config, tooling, progress, defaultBranch,
  loadMasterList = defaultLoadMasterList, loadDivisionNamespace = defaultLoadDivisionNamespace, writeFiles, fingerprint = prFingerprint,
}) {
  const report = (fields) => createStageReport({ stage: "Graph publish", ...fields });
  const division = config.divisions?.[0];
  const masterList = await loadMasterList({ gh, division, tooling });
  if (!masterList.available) {
    return { published: false, report: report({ outcome: "failed", summary: `The RelationshipMasterList is unavailable: ${masterList.reason}`, nextAction: RETRY, role: "owner team" }) };
  }
  const namespace = await loadDivisionNamespace({ gh, division, commit: masterList.source.commit });
  if (!("namespace" in namespace)) {
    return { published: false, report: report({ outcome: "failed", summary: `The primary division's namespace is unavailable: ${namespace.unavailable}`, nextAction: RETRY, role: "owner team" }) };
  }
  const divisionNamespace = namespace.namespace;
  const refused = (fields) => ({ published: false, report: report({ outcome: "failed", role: "owner team", ...fields }) });
  const blocked = await roundProblem({ git, gh });
  if (blocked) return refused(blocked);

  // The remote default branch is what reviewers merged; a local branch may be behind it.
  const base = await git.run("rev-parse", "--verify", "--quiet", `origin/${defaultBranch}`).then(() => `origin/${defaultBranch}`, () => defaultBranch);
  const exportRevision = await latestExportRevision(git, base);
  const accepted = Object.values(progress?.accepted ?? {});
  const held = progress ? heldClaims(progress) : [];
  const waiting = Object.values(progress?.returnedForReview ?? {}).sort(byReturnedId);
  const removed = await removedClaims({ git, base, progress });
  const fromRepository = sourcesOf(config).includes("repository");
  if (fromRepository && exportRevision && !(await git.run("merge-base", "--is-ancestor", exportRevision, "HEAD").then(() => true, () => false))) {
    return refused({ summary: "The approved export is newer than the one in this checkout, so nothing was written.", nextAction: "Pull the default branch, decide what the export returns, then publish again" });
  }

  const write = writeFiles ?? (async () => {
    if (!exportRevision) throw new Error(`${MANIFEST_PATH} has no history on ${base}: the Export pull request has not merged`);
    const kit = await loadGraphKit(cwd);
    const { paths } = await writeSourceGraph({ cwd, git, kit, accepted, relationships: masterList.relationships, divisionNamespace, denotes: joinableTerms(readVocabularyTtl(cwd)) });
    const record = buildGraphDecisions({ accepted, held, exportRevision, masterList: masterList.source, divisionNamespace, relationships: masterList.relationships });
    const decisionsFile = join(cwd, DECISIONS_FILES.Graph);
    mkdirSync(dirname(decisionsFile), { recursive: true });
    writeFileSync(decisionsFile, canonicalJson(record));
    saveProgress(cwd, progress);
    return [...paths, DECISIONS_FILES.Graph, PROGRESS_FILES.Graph];
  });

  const extract = fromRepository && exportRevision ? await loadExtract(extractAtRevision(git, exportRevision)) : null;
  const laterRound = (await committedView({ cwd, git })) !== null;
  const phaseIssue = (await loadPhaseIssues(gh)).Graph?.number ?? null;
  const bodyWith = (footer) => renderGraphPrBody({ phaseIssue, exportRevision, masterList: masterList.source, accepted, held, fingerprint: footer, removed, waiting, extract });
  await git.run("checkout", "-B", GRAPH_BRANCH);
  const paths = await write({ masterList, divisionNamespace });
  const found = fromRepository ? await secretsToPublish({ cwd, git, base, paths, body: bodyWith() }) : [];
  if (found.length) {
    return refused({ summary: "A secret is suspected in what would be published, so nothing was committed. The value is not shown.", affected: found, nextAction: "Take the value out of the claim, conflict or question that holds it, then publish again" });
  }
  if (paths.length) await git.run("add", "--", ...paths);
  const same = (...args) => git.run("diff", "--quiet", ...args).then(() => true, () => false);
  // After a publish that stopped before its pull request was open, the branch already holds this round's claims.
  const committed = laterRound && await same("--cached");
  if (committed && await same(base, "HEAD", "--", ...paths)) {
    return refused({ summary: "Nothing changed since the last round, so no pull request was opened.", nextAction: "Accept, amend or drop claims with the owner team, then publish again" });
  }
  const mergeBase = await git.run("merge-base", "HEAD", base);

  // A step that fails after this run made the source commit takes that commit back, so that "nothing was committed" stays true and the next run starts as this one did. When the commit cannot be taken back, or an earlier run made it, the report says that the claims are committed.
  const kitStep = async (args, failed = "The kit's check failed", sourceCommit = "none") => {
    const result = await exec("node", args, { cwd });
    if (result.code === 0) return null;
    const command = `node ${args.join(" ")}`;
    const stays = sourceCommit === "earlier" || (sourceCommit === "this run" && !(await git.run("reset", "--quiet", "HEAD~1").then(() => true, () => false)));
    return report({
      outcome: "failed",
      summary: stays
        ? `${failed}: ${command} exited ${result.code}. The accepted claims are committed on ${GRAPH_BRANCH}, and nothing was pushed.`
        : `${failed}, so nothing was committed: ${command} exited ${result.code}.`,
      affected: [command, ...result.stderr.split("\n").map((line) => line.trim()).filter(Boolean)],
      nextAction: `Correct the claims or the graph with the owner team, then run import-graph publish again${stays ? ` on ${GRAPH_BRANCH}` : ""}`,
      role: "owner team",
    });
  };
  const checkFailed = await kitStep(["scripts/check-source-graph.mjs", "--staged", "--base", mergeBase]);
  if (checkFailed) return { published: false, report: checkFailed };
  if (!committed) await git.run("commit", "-m", SOURCE_COMMIT);
  const sourceCommit = committed ? "earlier" : "this run";

  const renderFailed = await kitStep(["scripts/render-source-graph.mjs", ...(laterRound ? ["--source-rev", "HEAD"] : [])], "The view of the graph could not be rendered", sourceCommit);
  if (renderFailed) return { published: false, report: renderFailed };
  await git.run("add", "-A", "--", graphRoot(cwd));
  const viewFailed = await kitStep(["scripts/render-source-graph.mjs", "--check", "--staged"], "The rendered view of the graph failed the kit's check", sourceCommit);
  if (viewFailed) return { published: false, report: viewFailed };
  await git.run("commit", "-m", VIEW_COMMIT);
  // No pull request is open from the branch, so a remote branch left from an earlier round is replaced.
  await git.run("push", "--force", "-u", "origin", GRAPH_BRANCH);

  const footer = await fingerprint({ cwd, base, head: "HEAD" });
  const bodyFile = join(mkdtempSync(join(tmpdir(), "graph-pr-")), "body.md");
  writeFileSync(bodyFile, bodyWith(footer));
  const prUrl = (await gh.run(["pr", "create", "--repo", gh.repo, "--base", defaultBranch, "--head", GRAPH_BRANCH, "--title", "Import: Graph", "--body-file", bodyFile])).trim();
  return {
    published: true,
    prUrl,
    report: report({
      outcome: "succeeded",
      summary: `Published ${accepted.length} accepted claim${accepted.length === 1 ? "" : "s"} on ${GRAPH_BRANCH}, checked against ${describeMasterListSource(masterList.source)}. ${held.length} claim${held.length === 1 ? " is" : "s are"} held.`,
      outputs: [prUrl],
      affected: [...waiting.map(({ id, name }) => `${id} ${displayField(name)} still waits for review, and stays as it was published`), ...held.map((claim) => `${claim.claim} held: ${claim.reason}`)],
      nextAction: "Review the claims and their evidence, then approve the Graph pull request",
      role: "owner team",
    }),
  };
}
