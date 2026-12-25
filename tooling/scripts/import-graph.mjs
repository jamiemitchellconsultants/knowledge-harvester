#!/usr/bin/env node
// The import-graph helper CLI (C12): the rules the import-graph skill must not decide for itself. It checks
// the preconditions before reading content/, offers and steers GraphClaims, records conflicts, relationship
// proposals and questions, and saves the Graph ExtractionProgress after every change so a new session resumes.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createGh } from "./import/lib/gh.mjs";
import { createGit } from "./import/lib/git.mjs";
import { isDivisionDerived, loadGroupConfig, sourcesOf } from "./import/lib/group-config.mjs";
import { isProgram } from "./import/lib/is-program.mjs";
import { describeMasterListSource, loadMasterList as defaultLoadMasterList } from "./import/lib/master-list.mjs";
import { parseToolingManifest, TOOLING_MANIFEST_FILE } from "./import/lib/tooling-manifest.mjs";
import { loadPhaseIssues } from "./import/gate/tracking.mjs";
import { secretInInput, withoutSecrets } from "./import/lib/published-text.mjs";
import { REPOSITORY_MANIFEST_PATH } from "./import/lib/repository-manifest.mjs";
import { checkExtractionPreconditions } from "./import/extract/preflight.mjs";
import { loadProgress, saveProgress } from "./import/extract/progress.mjs";
import { markPagesDone, nextBatch, pageCounts } from "./import/extract/batches.mjs";
import { loadEvidence, otherEvidenceNote, readsExtract } from "./import/extract/evidence.mjs";
import { factSources } from "./import/lib/fact-evidence.mjs";
import { addQuestion, closeQuestion } from "./import/extract/questions.mjs";
import { formatResume, resumeSummary } from "./import/extract/resume.mjs";
import { returnedFirst } from "./import/extract/returned.mjs";
import { carryEvidence } from "./import/lib/evidence-carrier.mjs";
import { closeSkippedGraph } from "./import/graph/close-skipped.mjs";
import { joinableTerms, offerClaims } from "./import/graph/claims.mjs";
import { applyClaimSteering } from "./import/graph/steering.mjs";
import { RETURNED_OPERATIONS, decideReturnedClaim, describeReturnedClaims, dropAcceptedClaim } from "./import/graph/returned.mjs";
import { addConflict, closeConflict } from "./import/graph/conflicts.mjs";
import { draftRelationshipProposal, updateProposal } from "./import/graph/held.mjs";
import { publishGraph, readVocabularyTtl } from "./import/graph/publish.mjs";
import { emitStageReport } from "./import/lib/stage-report.mjs";

const PHASE = "Graph";
const COMMANDS = ["close-skipped", "preflight", "resume", "next-batch", "offer", "steer", "done", "conflict", "close-conflict",
  "question", "close-question", "propose-relationship", "proposal-status", "publish"];
const USAGE = `Usage: node scripts/import-graph.mjs <command> [options]
Commands: preflight | resume | next-batch [--size n] | offer --file <json> | steer --file <json> | done --pages <p1,p2>
          conflict --file <json> | close-conflict --id <a-n> --kind decided|deferred --text <t> [--keep <c-1,c-2>]
          question --file <json> | close-question --id <q-n> --kind resolved|deferred --text <t>
          propose-relationship --relationship <name> --definition <text> --claims <c-1,c-2>
          proposal-status --id <r-n> --status submitted|merged|rejected|deferred [--reference <url>]
          close-skipped | publish
`;
/** What a repository export adds. A group without one has nothing that could return, so its usage stays as it was (Q8). */
const RETURNED_USAGE = `With a repository export: returned | next-batch [--size n] [--skip-returned]
`;

/** Invalid input from the caller: exit 1 with the message. */
class InputError extends Error {}

/** Reads "owner/name" from the origin remote URL. */
async function ghRepoFromGit(cwd) {
  const url = await createGit({ cwd }).run("remote", "get-url", "origin").catch(() => "");
  const match = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url);
  return match ? match[1] : null;
}

/** The number of lines in a page file, or 0 when it is missing. */
function lineCounter(cwd) {
  return (path) => {
    const file = join(cwd, path);
    if (!existsSync(file)) return 0;
    const text = readFileSync(file, "utf8");
    if (text === "") return 0;
    return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  };
}

/**
 * CLI used by the import-graph skill; the same contract as import-vocabulary's main, on the Graph progress file (B29, Q5).
 * In a division-derived group, content/_repository/ is never read and returned is not offered (B40).
 * Commands:
 * - preflight: the Graph preconditions (B26)
 * - resume, next-batch [--size n], done --pages <paths>
 * - returned, only with a repository export: the claims that an export returned for review, with their causes and evidence (B36). next-batch is then refused while claims wait, unless the team puts them off with --skip-returned
 * - offer --file <json array of claims>: listed relationships are offered, unlisted ones held (B27, B28)
 * - steer --file <json op>: accept, drop, set-citations or set-conditions (B54, B56); for a returned claim also confirm, amend and drop-returned (B36). With a repository export, drop also takes back an accepted claim
 * - conflict --file <{claims, summary}>, close-conflict --id --kind decided|deferred --text [--keep ids] (B56)
 * - question --file <json>, close-question --id --kind resolved|deferred --text
 * - propose-relationship --relationship --definition --claims <ids>: drafts import/relationship-proposals/<name>.md (B28)
 * - proposal-status --id --status submitted|merged|rejected|deferred [--reference url]
 * - close-skipped: closes the Graph sub-issue as not planned when graph is "skipped" (B25); it needs no preflight
 * - publish: writes the source graph, the decisions and the progress, runs the kit's check, commits the source and then the generated view, and opens the Graph pull request (B30); exit 0 when published, 2 otherwise
 *
 * A --file path is read from the group checkout, unless it is absolute.
 * Every command except close-skipped and preflight first runs the preflight and stops with exit 2 before reading content/ when it fails (B26). Each state-changing command saves progress before printing its JSON result (Q5). In a group with a source repository, the pages of its export are offered by fact (B23), and input with a suspected secret is refused (B28). A command first brings the record up to the export in the checkout, and returns the claims that it affects (B35).
 * @param {{argv: string[], cwd: string, env: Record<string, string|undefined>, gh?: object, loadMasterList?: Function, stdout?: {write(t: string): unknown}}} options Context; loadMasterList is injectable for tests.
 * @returns {Promise<number>} 0 done, 1 refused or invalid input, 2 preconditions failed or an error.
 */
export async function main({ argv, cwd, env, gh, loadMasterList = defaultLoadMasterList, stdout = process.stdout }) {
  const [command, ...rest] = argv;
  const option = (name) => {
    const index = rest.indexOf(name);
    if (index === -1) return null;
    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--")) throw new InputError(`${name} needs a value`);
    return value;
  };
  const required = (name) => option(name) ?? (() => { throw new InputError(`${command} needs ${name}`); })();
  const list = (name) => required(name).split(",").map((v) => v.trim()).filter(Boolean);
  const readJson = (name) => {
    const path = required(name);
    try {
      return JSON.parse(readFileSync(resolve(cwd, path), "utf8"));
    } catch (error) {
      throw new InputError(`${path} is not readable JSON: ${error.message}`);
    }
  };
  const print = (value) => stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  const exportsRepository = readsExtract(cwd);
  if (![...COMMANDS, ...(exportsRepository ? ["returned"] : [])].includes(command)) {
    stdout.write(USAGE + (exportsRepository ? RETURNED_USAGE : ""));
    return 2;
  }

  try {
    const config = loadGroupConfig(cwd);
    const repo = gh ? null : env.GITHUB_REPOSITORY ?? (await ghRepoFromGit(cwd));
    if (!gh && !repo) throw new Error("cannot tell which GitHub repository this is; set GITHUB_REPOSITORY=owner/name");
    const ghClient = gh ?? createGh({ repo });

    if (command === "close-skipped") {
      const result = await closeSkippedGraph({ gh: ghClient, config, phaseIssues: await loadPhaseIssues(ghClient) });
      print(result);
      return "closed" in result ? 0 : 1;
    }

    const toolingPath = join(cwd, TOOLING_MANIFEST_FILE);
    const tooling = existsSync(toolingPath) ? parseToolingManifest(readFileSync(toolingPath, "utf8")) : null;
    const missing = await checkExtractionPreconditions({ config, gh: ghClient, phase: PHASE, tooling, loadMasterList });
    if (command === "preflight") {
      if (!missing.length) {
        const list = await loadMasterList({ gh: ghClient, division: config.divisions[0], tooling });
        if (list.source) stdout.write(`Read the RelationshipMasterList from ${describeMasterListSource(list.source)}.\n`);
      }
      const note = otherEvidenceNote(cwd, config);
      print({ ready: missing.length === 0, missing, ...(note ? { note } : {}) });
      return missing.length ? 2 : 0;
    }
    if (missing.length) {
      stdout.write(`import-graph: extraction cannot start; nothing in content/ was read.\n${missing.map((m) => `- ${m}`).join("\n")}\n`);
      return 2;
    }

    const fromRepository = sourcesOf(config).includes("repository");
    // A division-derived extract is never evidence for a claim (B40, ADR 0019), so it is neither required nor read.
    const divisionDerived = isDivisionDerived(config);
    if (!divisionDerived && !sourcesOf(config).includes("confluence") && !exportsRepository) {
      throw new Error(`${REPOSITORY_MANIFEST_PATH} is not in this checkout: pull the approved export first`);
    }
    const clean = (value, where) => {
      const problem = fromRepository ? secretInInput(value, where) : null;
      if (problem) throw new InputError(problem);
      return value;
    };
    const readInput = () => clean(readJson("--file"), "the file");
    const readText = (name = "--text") => clean(required(name), name);
    // A record may hold text that a rule suspects only now.
    const safe = (value) => (fromRepository ? withoutSecrets(value) : value);
    const evidence = await loadEvidence(cwd, { skipExtract: divisionDerived });
    const { manifest, extract, gaps } = evidence;
    const progress = loadProgress(cwd, PHASE);
    // A session may hold claims that were not merged when the export ran (ADR 0014).
    if (extract && carryEvidence({ progress, extract }).changed) saveProgress(cwd, progress);
    const masterList = await loadMasterList({ gh: ghClient, division: config.divisions[0], tooling });
    const ctx = {
      terms: new Set(joinableTerms(readVocabularyTtl(cwd)).keys()), relationships: masterList.relationships ?? new Map(), retired: masterList.retired ?? new Map(),
      gaps, lineCount: lineCounter(cwd),
    };
    const outcome = (result) => {
      const refused = "refused" in result || (result.rejected?.length ?? 0) > 0;
      if (!("refused" in result)) saveProgress(cwd, progress);
      print(safe(result));
      return refused ? 1 : 0;
    };

    const withSources = (claim) => ({ ...claim, sources: factSources(claim.citations, extract) });
    // What the team is shown before it decides: each claim with the lines of the source that state it (B23).
    const withProposals = (result) => (extract
      ? { ...result, proposals: [...result.offered, ...result.held].map((id) => withSources(progress.pendingProposals[id])).map(({ id, subject, relationship, object, sources }) => ({ id, claim: `${subject} ${relationship} ${object}`, sources })) }
      : result);

    switch (command) {
      case "resume": {
        const { done, total } = pageCounts({ evidence, progress });
        const found = resumeSummary(progress, total, done);
        const summary = safe(extract ? { ...found, pending: found.pending.map(withSources) } : found);
        print({ ...summary, markdown: formatResume(summary) });
        return 0;
      }
      case "returned":
        print(safe(describeReturnedClaims({ progress, extract })));
        return 0;
      case "next-batch": {
        const waiting = returnedFirst(progress, "claim");
        if (waiting && !rest.includes("--skip-returned")) throw new InputError(waiting);
        const size = Number(option("--size") ?? 10);
        if (!Number.isInteger(size) || size < 1) throw new InputError("--size must be a whole number of at least 1");
        print(nextBatch({ manifest, extract, progress, size }));
        return 0;
      }
      case "offer":
        return outcome(withProposals(offerClaims(progress, readInput(), ctx)));
      case "steer": {
        const op = readInput();
        if (extract && RETURNED_OPERATIONS.includes(op?.op)) return outcome(decideReturnedClaim(progress, op, ctx));
        if (extract && op?.op === "drop" && Object.hasOwn(progress.accepted, op.id)) return outcome(dropAcceptedClaim(progress, op));
        return outcome(applyClaimSteering(progress, op, ctx));
      }
      case "done": {
        try {
          markPagesDone(progress, list("--pages"), manifest, extract);
        } catch (error) {
          throw new InputError(error.message);
        }
        saveProgress(cwd, progress);
        const { done, total } = pageCounts({ evidence, progress });
        print({ pagesDone: done, totalPages: total });
        return 0;
      }
      case "conflict":
        return outcome(addConflict(progress, readInput()));
      case "close-conflict": {
        const keep = option("--keep");
        return outcome(closeConflict(progress, required("--id"), { kind: required("--kind"), text: readText(), ...(keep ? { keep: keep.split(",").map((v) => v.trim()) } : {}) }));
      }
      case "question":
        return outcome(addQuestion(progress, readInput(), gaps));
      case "close-question":
        return outcome(closeQuestion(progress, required("--id"), { kind: required("--kind"), text: readText() }));
      case "propose-relationship": {
        if (!config.divisions[0]) throw new InputError("confluence-import.json names no target divisions, so there is no division to propose to");
        let result;
        try {
          result = draftRelationshipProposal({ cwd, progress, relationship: readText("--relationship"), definition: readText("--definition"), claims: list("--claims"), primaryDivision: config.divisions[0] });
        } catch (error) {
          throw error instanceof InputError ? error : new InputError(error.message);
        }
        return outcome(result);
      }
      case "proposal-status": {
        let result;
        try {
          const reference = clean(option("--reference"), "--reference");
          result = updateProposal(progress, required("--id"), { status: required("--status"), ...(reference ? { reference } : {}) });
        } catch (error) {
          throw error instanceof InputError ? error : new InputError(error.message);
        }
        return outcome(result);
      }
      case "publish": {
        const repoName = repo ?? ghClient.repo;
        const info = await ghClient.api(ghClient.repoPath("")).catch(() => null);
        const defaultBranch = env.DEFAULT_BRANCH ?? info?.default_branch ?? "main";
        await createGit({ cwd }).run("fetch", "origin", defaultBranch).catch(() => {});
        const result = await publishGraph({
          cwd, git: createGit({ cwd }), gh: ghClient, config, tooling, progress, defaultBranch,
          repoUrl: `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${repoName}`, loadMasterList,
        });
        emitStageReport(result.report, { stdout, env });
        return result.published ? 0 : 2;
      }
      default:
        return 2;
    }
  } catch (error) {
    stdout.write(`import-graph: ${error.message}\n`);
    return error instanceof InputError ? 1 : 2;
  }
}

if (isProgram(import.meta.url)) {
  process.exitCode = await main({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env });
}
