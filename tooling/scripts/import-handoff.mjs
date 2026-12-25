#!/usr/bin/env node
// The reader handoff command (C10, ADR 0004): `node scripts/import-handoff.mjs --path <file> | --term <name> | --claim <id> | --fact <id> [--revision <rev>] [--json]`.
import { isAbsolute, relative, sep } from "node:path";
import { createGh } from "./import/lib/gh.mjs";
import { createGit } from "./import/lib/git.mjs";
import { isProgram } from "./import/lib/is-program.mjs";
import { createStageReport, emitStageReport } from "./import/lib/stage-report.mjs";
import { parseManifest, MANIFEST_PATH } from "./import/lib/confluence-manifest.mjs";
import { describeManifest, describePage, traceArtefact } from "./import/handoff/trace.mjs";
import { termTraceGaps, traceTerm } from "./import/handoff/trace-term.mjs";
import { traceClaim } from "./import/handoff/trace-claim.mjs";
import { describeExtract, describeExtractPage, traceFact } from "./import/handoff/trace-fact.mjs";
import { extractAtRevision, loadExtract } from "./import/lib/extract-store.mjs";
import { withoutSecrets } from "./import/lib/published-text.mjs";
import { askNote } from "./import/lib/division-review.mjs";
import { displayField } from "./import/lib/safe-text.mjs";
import { EXTRACT_FOLDER, REPOSITORY_MANIFEST_PATH } from "./import/lib/repository-manifest.mjs";

/** Reads "owner/name" from env or from the origin remote URL. */
async function repositoryOf(env, git) {
  if (env.GITHUB_REPOSITORY) return env.GITHUB_REPOSITORY;
  const url = await git.run("remote", "get-url", "origin").catch(() => "");
  const match = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url);
  return match ? match[1] : null;
}

/** How a report names cited lines in the source. */
const sourceLines = ({ path, commit, lines, evidenceKind }) => `${path}@${commit} lines ${lines[0]}–${lines[1]} (${evidenceKind})`;

/** How a report names one entry of a term's evidence: a page's address, or a fact and the source lines behind it. */
const evidenceLines = (entry) => (entry.fact
  ? [`${entry.fact} in ${entry.path} lines ${entry.lines[0]}–${entry.lines[1]}: ${entry.statement}`, ...entry.sources.map((source) => `${entry.fact} rests on ${sourceLines(source)} in ${entry.repository}, reviewed at ${entry.reviewedAt}`)]
  : [`${entry.path}: ${entry.url} (version ${entry.version})`]);

const short = (commit) => commit.slice(0, 7);
const replacedBy = (replacements) => (replacements.length ? ` It is replaced by ${replacements.join(", ")}.` : "");

/** How a report says that a term's evidence changed after it was approved (B37). */
function changeLine({ cause, reason, fact, reviewedAt, replacements, sourceTerm }, currentCommit) {
  const now = `the current export is at ${short(currentCommit)}`;
  if (!sourceTerm) return `evidence changed, ${cause}: ${reason} ${fact} was reviewed at ${short(reviewedAt)}; ${now}.${replacedBy(replacements)}`;
  const says = [["It says now", sourceTerm.current], ["It said", sourceTerm.earlier]].filter(([, text]) => text).map(([words, text]) => ` ${words}: ${text}`);
  return `evidence changed, ${cause}: ${reason} In the source, ${now}.${says.join("")}`;
}

/** What a term's evidence counts as, such as "1 page" or "2 facts and 1 page". */
function evidenceCount(evidence) {
  const count = (number, word) => `${number} ${word}${number === 1 ? "" : "s"}`;
  const facts = evidence.filter(({ fact }) => fact).length, pages = evidence.length - facts;
  return [...(facts ? [count(facts, "fact")] : []), ...(pages || !facts ? [count(pages, "page")] : [])].join(" and ");
}

/** The --term handoff (B75): prints the term's trace and returns 0 only when it is complete. */
async function termHandoff({ term, revision, json, cwd, env, gh, git, stdout }) {
  const gitClient = git ?? createGit({ cwd });
  try {
    const repo = gh ? null : await repositoryOf(env, gitClient);
    if (!gh && !repo) throw new Error("cannot tell which GitHub repository this is; set GITHUB_REPOSITORY=owner/name");
    const traced = await traceTerm({ git: gitClient, gh: gh ?? createGh({ repo }), term, revision });
    // Where facts about a source are published, an earlier text can hold what newer rules suspect (B69).
    const trace = traced.evidenceState ? withoutSecrets(traced) : traced;
    const gaps = termTraceGaps(trace);
    if (json) {
      stdout.write(`${JSON.stringify({ trace, gaps }, null, 2)}\n`);
    } else {
      emitStageReport(createStageReport({
        stage: "Handoff",
        outcome: gaps.length ? "failed" : "succeeded",
        summary: trace.decision
          ? `${term} is ${trace.reuses ? `reused from ${trace.reuses}` : "declared"} at ${trace.ttl.revision.slice(0, 7)} and was accepted for: ${trace.decision.rationale} Its evidence is ${evidenceCount(trace.evidence)} at Export revision ${(trace.exportRevision ?? "").slice(0, 7)}.`
          : `${term} has no ReviewDecision at ${trace.ttl.revision.slice(0, 7)}.`,
        outputs: [...(trace.ttl.pullRequest ? [trace.ttl.pullRequest.url] : []), ...trace.evidence.flatMap(evidenceLines)],
        affected: [...gaps, ...trace.limitations.map((l) => `limitation: ${l}`), ...(trace.evidenceState?.changes ?? []).map((change) => changeLine(change, trace.evidenceState.currentCommit))],
        ...(gaps.length ? { nextAction: "Use the approved revision named in the trace, or ask the owner team which revision is approved", role: "owner team" } : {}),
      }), { stdout, env });
    }
    return gaps.length ? 1 : 0;
  } catch (error) {
    stdout.write(`import-handoff: ${error.message}\n`);
    return 2;
  }
}

/** The --claim handoff (B86): prints the claim's trace as JSON; 0 when it has a decision, 1 when it has none, 2 on error. */
async function claimHandoff({ claimId, revision, cwd, env, gh, git, stdout }) {
  const gitClient = git ?? createGit({ cwd });
  try {
    const repo = gh ? null : await repositoryOf(env, gitClient);
    if (!gh && !repo) throw new Error("cannot tell which GitHub repository this is; set GITHUB_REPOSITORY=owner/name");
    const trace = await traceClaim({ git: gitClient, gh: gh ?? createGh({ repo }), claimId, revision });
    stdout.write(`${JSON.stringify({ trace }, null, 2)}\n`);
    return trace.decision ? 0 : 1;
  } catch (error) {
    stdout.write(`import-handoff: ${error.message}\n`);
    return 2;
  }
}

/** What an ArtefactTrace lacks before a reader can rely on the file; empty when a merged pull request, an approval on its head and the scope statement are there. */
function approvalGaps(trace) {
  const { path, commit, pullRequest, approvalCoversMergedHead, scopeStated } = trace;
  if (!pullRequest) return [`${path} has no merged pull request for commit ${commit}`];
  const gaps = [];
  if (!approvalCoversMergedHead) gaps.push(`pull request #${pullRequest.number} has no approval on its merged head ${pullRequest.headSha}`);
  if (!scopeStated) gaps.push(`pull request #${pullRequest.number} does not state the approval scope for its phase`);
  return gaps;
}

/** The --fact handoff (B10): prints where a fact comes from and the approval that covers it; 0 when the approval is complete, 1 when it is not, 2 on error. */
async function factHandoff({ fact, revision, json, cwd, env, gh, git, stdout }) {
  const gitClient = git ?? createGit({ cwd });
  try {
    const repo = gh ? null : await repositoryOf(env, gitClient);
    if (!gh && !repo) throw new Error("cannot tell which GitHub repository this is; set GITHUB_REPOSITORY=owner/name");
    const trace = withoutSecrets(await traceFact({ git: gitClient, gh: gh ?? createGh({ repo }), fact, revision }));
    const gaps = approvalGaps(trace.trace);
    if (json) {
      stdout.write(`${JSON.stringify({ trace, gaps }, null, 2)}\n`);
    } else {
      const { statement, repository, citations, confirmation, superseded } = trace;
      const approval = trace.trace.pullRequest ? ` It was published in pull request #${trace.trace.pullRequest.number}.` : "";
      const { division } = trace;
      const nodes = division?.nodes.map(({ iri, kind }) => `${iri} (${kind})`).join(", ");
      const fromDivision = division ? ` It was read from ${division.pin.repository}@${division.pin.commit} for ${division.pin.sourceId}${nodes ? `, and rests on the graph nodes ${nodes}` : ""}.` : "";
      emitStageReport(createStageReport({
        stage: "Handoff",
        outcome: gaps.length ? "failed" : "succeeded",
        summary: `${fact}: ${statement} It is evidence of practice in ${repository}, ${confirmation ? `confirmed in ${confirmation}` : "not confirmed by anyone who knows the system"}.${approval}${fromDivision}`,
        outputs: [...citations.map(sourceLines), ...(trace.trace.pullRequest ? [trace.trace.pullRequest.url] : [])],
        affected: [...gaps, ...(superseded ? [`${fact} is superseded (${superseded.cause}): ${superseded.reason}${replacedBy(superseded.replacements)}`] : []), ...(division?.correction ? [`${fact} was corrected by the owner team: ${division.correction} (${askNote(division.correctionAsk, displayField)})`] : [])],
        ...(gaps.length ? { nextAction: "Use the approved revision named in the trace, or ask the owner team which revision is approved", role: "owner team" } : {}),
      }), { stdout, env });
    }
    return gaps.length ? 1 : 0;
  } catch (error) {
    stdout.write(`import-handoff: ${error.message}\n`);
    return 2;
  }
}

/** What a traced file says about itself: either manifest, or a page of either export; null for any other file. */
async function describe({ path, text, git, revision }) {
  if (path === MANIFEST_PATH) return describeManifest(parseManifest(text));
  if (path === REPOSITORY_MANIFEST_PATH) return withoutSecrets(describeExtract(await loadExtract(extractAtRevision(git, revision))));
  if (!path.startsWith("content/") || !path.endsWith(".md")) return null;
  return path.startsWith(`${EXTRACT_FOLDER}/`) ? withoutSecrets(describeExtractPage(text)) : describePage(text);
}

/**
 * CLI: `node scripts/import-handoff.mjs --path <file> | --term <name> | --claim <id> | --fact <id> [--revision <rev>] [--json]`. It prints the trace with the manifest or page description, or an accepted term's trace (B75), as a stage report or as JSON.
 * With --claim it prints a published claim's trace as JSON (B86), and exits 0 when the claim has a decision, 1 when it has none and 2 on error.
 * With --fact it prints where a fact of a repository export comes from, and the approval that covers it (B10); for a division-derived fact, also the division commit, the source id and the graph nodes beside it, and any correction (B16).
 * With --term it exits 0 only when the decision exists, both forms trace to the same approved pull request with an approval on its head, and every evidence page and fact was found. It also says when the evidence has changed since the term was reviewed (B37), which does not change the exit code: the published version stands.
 * An absolute --path is read as the file's path in the checkout; one outside the checkout ends with exit 2. So does a path that the revision does not hold, for example because a later export removed the page: a copy in the working tree is never described as the revision's.
 * @param {{argv: string[], cwd: string, env: Record<string, string|undefined>, gh?: object, git?: object, stdout?: {write(t: string): unknown}}} options Context.
 * @returns {Promise<number>} 0 when a merged pull request, an approval on its head and the scope statement are found; 1 otherwise; 2 on error.
 */
export async function main({ argv, cwd, env, gh, git, stdout = process.stdout }) {
  const option = (name) => {
    const index = argv.indexOf(name);
    return index === -1 ? null : argv[index + 1] ?? null;
  };
  const given = option("--path");
  // Git names a file by its path in the repository, so an absolute path is turned into that.
  const path = given !== null && isAbsolute(given) ? relative(cwd, given).split(sep).join("/") : given;
  if (path !== null && (path === "" || path.startsWith("../") || path === ".." || isAbsolute(path))) {
    stdout.write("import-handoff: --path names a file outside this repository\n");
    return 2;
  }
  const term = option("--term");
  const claimId = option("--claim");
  const fact = option("--fact");
  const revision = option("--revision") ?? "HEAD";
  const json = argv.includes("--json");
  if (!path && !term && !claimId && !fact) {
    stdout.write("Usage: node scripts/import-handoff.mjs --path <file> | --term <name> | --claim <id> | --fact <id> [--revision <rev>] [--json]\n");
    return 2;
  }
  if (claimId) return claimHandoff({ claimId, revision, cwd, env, gh, git, stdout });
  if (fact) return factHandoff({ fact, revision, json, cwd, env, gh, git, stdout });
  if (term) return termHandoff({ term, revision, json, cwd, env, gh, git, stdout });

  const gitClient = git ?? createGit({ cwd });
  try {
    const repo = gh ? null : await repositoryOf(env, gitClient);
    if (!gh && !repo) throw new Error("cannot tell which GitHub repository this is; set GITHUB_REPOSITORY=owner/name");
    const ghClient = gh ?? createGh({ repo });
    const traced = await traceArtefact({ git: gitClient, gh: ghClient, path, revision });
    const trace = path.startsWith(`${EXTRACT_FOLDER}/`) ? withoutSecrets(traced) : traced;
    // Only the revision's own file is described: a copy left in the working tree is not what the revision holds.
    const text = await gitClient.show(trace.revision, path);
    if (text === null) throw new Error(`${path} is not in the repository at ${trace.revision.slice(0, 7)}, so there is nothing to describe there. Name a revision that holds it with --revision`);
    const description = await describe({ path, text, git: gitClient, revision: trace.revision });
    const gaps = approvalGaps(trace);

    if (json) {
      stdout.write(`${JSON.stringify({ trace, description }, null, 2)}\n`);
    } else {
      emitStageReport(createStageReport({
        stage: "Handoff",
        outcome: gaps.length ? "failed" : "succeeded",
        summary: trace.pullRequest
          ? `${path} at ${trace.revision.slice(0, 7)} was introduced by ${trace.commit.slice(0, 7)}, merged in pull request #${trace.pullRequest.number} (${trace.phase ?? "no phase marker"}).`
          : `${path} at ${trace.revision.slice(0, 7)} was last changed by ${trace.commit.slice(0, 7)}, which no merged pull request introduced.`,
        outputs: trace.pullRequest ? [trace.pullRequest.url] : [],
        affected: gaps,
        ...(gaps.length ? { nextAction: "Use the approved revision named in the trace, or ask the owner team which revision is approved", role: "owner team" } : {}),
      }), { stdout, env });
    }
    return gaps.length ? 1 : 0;
  } catch (error) {
    stdout.write(`import-handoff: ${error.message}\n`);
    return 2;
  }
}

if (isProgram(import.meta.url)) {
  process.exitCode = await main({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env });
}
