#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigError, GROUP_CONFIG_FILE, loadGroupConfig, missingRepositoryPreconditions } from "./import/lib/group-config.mjs";
import { canonicalJson } from "./import/lib/canonical-json.mjs";
import { scanText } from "./import/lib/content-scanner.mjs";
import { createGh } from "./import/lib/gh.mjs";
import { createGit } from "./import/lib/git.mjs";
import { isProgram } from "./import/lib/is-program.mjs";
import { createStageReport, formatStageReport } from "./import/lib/stage-report.mjs";
import { checkAccess, noAccessReport } from "./import/repository/access.mjs";
import { displayField, finishBatch, readEvidence, visible } from "./import/repository/batches.mjs";
import { describeFailure, HelperError, InputError, preconditionReport, preflight, readOptions, stopReport } from "./import/repository/cli-support.mjs";
import { confirmFacts } from "./import/repository/confirmations.mjs";
import { correctFact, withholdText } from "./import/repository/corrections.mjs";
import { offerFacts } from "./import/repository/facts.mjs";
import { recordGap } from "./import/repository/gaps.mjs";
import { REPOSITORY_EXPORT_BRANCH, discardRun, localBranchProblem, readPublished } from "./import/repository/group-repository.mjs";
import { createSourceGit } from "./import/repository/git-runner.mjs";
import { loadRepositoryProgress, saveRepositoryProgress } from "./import/repository/progress.mjs";
import { publishRepositoryExport, publishRepositoryExportLocally } from "./import/repository/publish.mjs";
import { findReferences, searchNames } from "./import/repository/references.mjs";
import { formatRepositoryResume, sourceTermsLine } from "./import/repository/resume.mjs";
import { openSource, removeClone } from "./import/repository/source-reader.mjs";
import { copiedFrom, createSourceTexts } from "./import/repository/source-texts.mjs";
import { commitGoneNote } from "./import/repository/re-export.mjs";
import { loadRunUnderReview } from "./import/repository/review-run.mjs";
import { steerFacts } from "./import/repository/steering.mjs";
import { compareWithSource, formatSurvey, surveySource } from "./import/repository/survey.mjs";
import { kindsNotFound, runCounts, selectionDifference, startRun } from "./import/repository/start.mjs";

const COMMANDS = ["survey", "status", "preflight", "start", "resume", "stop", "abandon", "next-batch", "show", "done", "offer", "steer", "gap", "find-references", "correct", "withhold", "confirm", "publish"];
const MOST_NAMES = 50;
const USAGE = "Usage: node scripts/repository-export.mjs <command> [options]\nCommands: " + COMMANDS.join(", ") + "\n";

function success(summary, affected = [], nextAction = null) {
  return createStageReport({ stage: "Repository export", outcome: "succeeded", summary, affected, nextAction, role: "owner team" });
}

/** Names for a report, with a count in place of what would make it too long to read. */
function shortList(names) {
  return names.slice(0, MOST_NAMES).join(", ") + (names.length > MOST_NAMES ? ` and ${names.length - MOST_NAMES} more` : "");
}

/** The values of an option that takes several, separated by commas. */
const listOption = (value) => (value ?? "").split(",").map((item) => item.trim()).filter(Boolean);

/** What a run that follows an approved export found (B32, B35). */
function carriedLines({ progress, carried }) {
  const { superseded, toRead, withheld, notes, kinds } = carried;
  return [
    "Superseded now: " + (shortList(superseded) || "none"),
    ...superseded.slice(0, MOST_NAMES).map((id) => `${id}, ${progress.facts[id].superseded.cause}: ${progress.facts[id].superseded.reason}`),
    "To read: " + (shortList(toRead.map(displayField)) || "none"),
    ...(notes.length ? ["Notes updated: " + shortList(notes.map(({ fact }) => fact))] : []),
    ...kinds.slice(0, MOST_NAMES).map(({ fact, from, to }) => `Evidence kind updated: ${fact}, ${from} to ${to}`),
    ...(kinds.length > MOST_NAMES ? [`Evidence kind updated: ${kinds.length - MOST_NAMES} more facts`] : []),
    ...(withheld.length ? ["Withheld, because a secret was suspected: " + shortList(withheld.map(({ place, rule }) => `${place} (${rule})`)), STILL_IN_HISTORY] : []),
  ];
}

const STILL_IN_HISTORY = "A withheld value is still in this repository's history, and may be in earlier pull requests";
const TELL_OWNERS = "Tell the source repository's owners, without repeating the value, so that they can replace the secret. Then review what rests on the text and publish";

const FOLLOWS = { "re-export": "It is a re-export, which follows", correction: "It is for corrections and confirmations only, at the commit and with the path rules of" };

function runReport({ progress, started, carried }) {
  const counts = Object.entries(runCounts(progress)).map(([name, value]) => name + " " + value);
  const missing = kindsNotFound(progress);
  const { kind, commit, previousCommit, earlierCommitGone } = progress.run;
  const summary = "Run " + (started ? "started" : "carried on") + " at " + commit + ". "
    + (previousCommit ? `${FOLLOWS[kind]} the approved export at ${previousCommit}. ` : "") + counts.join(", ")
    + (missing.length ? ". Kinds of evidence not found, which is not a failure: " + missing.join(", ") : "");
  const affected = Object.values(progress.paths).filter((state) => state.outcome)
    .map((state) => displayField(state.path) + " is " + state.outcome + ": " + displayField(state.reason));
  if (carried) affected.unshift(...carriedLines({ progress, carried }));
  if (earlierCommitGone) affected.unshift(commitGoneNote(previousCommit));
  if (started) {
    for (const path of progress.agentText) affected.push(displayField(path) + " holds text addressed to an AI agent");
    if (progress.ontology?.terms.length) affected.push(sourceTermsLine(progress));
  }
  const suspected = affected.some((line) => line.includes("a secret was suspected"));
  return success(summary, affected, suspected ? "Tell the source repository's owners about each suspected secret." : null);
}

async function openRun({ progress, cwd, env }) {
  const reader = await openSource({ cwd, env, url: progress.run.url });
  if (!await reader.has(progress.run.commit)) throw new InputError("The pinned commit is unavailable. Restore it or use abandon.");
  return reader;
}

// Each prints one JSON value, so that the agent can read a refusal as well as a result.
const DRAFTING = {
  async offer({ progress, options, texts }) {
    const facts = options.json("--file");
    if (!Array.isArray(facts)) throw new InputError("--file needs a JSON list of facts");
    return offerFacts(progress, facts, { progress, texts: await texts() });
  },
  async steer({ progress, options, texts }) {
    return steerFacts(progress, options.json("--file"), { progress, texts: await texts() });
  },
  async gap({ progress, options, texts }) {
    const gap = options.json("--file");
    const result = recordGap(progress, gap);
    const path = result.refused ? null : await copiedFrom(gap.examined, await texts());
    return path === null ? result : { refused: "examined: repeats three or more lines of " + displayField(path) };
  },
  async "find-references"({ progress, options, texts }) {
    const names = listOption(options.required("--names")), except = listOption(options.option("--except"));
    if (!names.length || names.some((name) => !searchNames(name).length)) throw new InputError("--names needs names of two or more characters, separated by commas");
    const unknown = except.find((path) => !Object.hasOwn(progress.paths, path));
    if (unknown) throw new InputError(displayField(unknown) + " is not in the selection");
    return { names, paths: findReferences({ names, except, texts: await (await texts()).all() }) };
  },
};

async function draftCommand({ command, ...context }) {
  const texts = async () => createSourceTexts({ reader: await openRun(context), progress: context.progress });
  const result = await DRAFTING[command]({ ...context, texts });
  if (!result.refused && command !== "find-references") saveRepositoryProgress(context.cwd, context.progress);
  return { text: visible(JSON.stringify(result, null, 2)) + "\n", code: result.refused || result.rejected?.length ? 1 : 0 };
}

/** What the team asks of a published text (B61, B62, B69). Each takes the record and the source's texts, and returns a refusal or what it did. */
const CHANGES = {
  async correct({ options }, progress, texts) {
    const input = options.json("--file");
    const result = correctFact(progress, input);
    const path = result.refused ? null : await copiedFrom(input.reason, texts);
    return path === null ? result : { refused: "reason: repeats three or more lines of " + displayField(path) };
  },
  async withhold({ options }, progress) {
    const number = options.option("--disagreement");
    return withholdText(progress, { fact: options.option("--fact"), gap: options.option("--gap"), disagreement: number === null ? null : Number(number) });
  },
  async confirm({ options }, progress) {
    return confirmFacts(progress, { facts: listOption(options.required("--facts")), record: options.required("--record") });
  },
};

function changeReport({ corrected, toRead, withheld, confirmed }) {
  if (confirmed) return success(`Confirmed, with the link to the record: ${shortList(confirmed)}.`, [], "Publish when the team says so. A fact that this run adds loses its confirmation if it is reworded, merged or split");
  if (withheld) return success(`Withheld the text of ${withheld}.`, [STILL_IN_HISTORY], TELL_OWNERS);
  return success(`${corrected} is marked superseded, with the team's reason.`, ["To read: " + (shortList(toRead.map(displayField)) || "none")],
    `Read the paths named with next-batch, offer any replacement with "replaces": ["${corrected}"], and publish when the team says so`);
}

/** What is published, for a new run. In local mode, a run that could not be published later is refused before any work goes into it. */
async function startingPoint({ cwd, config }) {
  const problem = config.localMode ? await localBranchProblem(createGit({ cwd })) : null;
  if (problem) throw new InputError(`${problem.reason} ${problem.nextAction}.`);
  return readPublished(cwd, { local: config.localMode });
}

const NOTHING_TO = { correct: "correct", withhold: "withhold anything from", confirm: "confirm anything in" };

/** Corrects, withholds or confirms a published text, in the open run or in a new one at the approved commit, whatever the revision points to now. */
async function changeCommand(context) {
  const { command, progress, cwd, config, env } = context;
  const change = (record, reader) => CHANGES[command](context, record, createSourceTexts({ reader, progress: record }));
  if (progress.run?.status === "open") {
    const result = await change(progress, await openRun(context));
    if (result.refused) throw new InputError(result.refused);
    saveRepositoryProgress(cwd, progress);
    return formatStageReport(changeReport(result));
  }
  const published = await startingPoint({ cwd, config });
  if (!published.extract) throw new InputError(`There is no approved export to ${NOTHING_TO[command]}.`);
  const result = await startRun({ cwd, config, env, revision: null, progress, published, at: published.extract.manifest.source.commit, change });
  if (result.refused) throw new InputError(result.refused);
  return formatStageReport(runReport(result)) + "\n" + formatStageReport(changeReport(result.changed));
}

async function batchCommand({ command, progress, cwd, env, options }) {
  if (command === "done") {
    const result = finishBatch(progress);
    if (result.refused) throw new InputError(result.refused);
    saveRepositoryProgress(cwd, progress);
    return formatStageReport(success("Batch completed. Paths finished: " + result.read.length));
  }
  const request = {};
  if (command === "show") {
    request.path = options.required("--path");
    request.range = options.option("--lines");
  } else {
    request.size = Number(options.option("--size") ?? 10);
    if (!Number.isSafeInteger(request.size) || request.size < 1) throw new InputError("--size needs a positive integer");
  }
  const reader = await openRun({ progress, cwd, env });
  const text = await readEvidence(reader, progress, request);
  if (!text) return formatStageReport(success("Every selected path has been read."));
  if (command === "next-batch") saveRepositoryProgress(cwd, progress);
  return text;
}

/** What only looks at the source (B31, B52). Each gets a reader on a clone of its own, so that an open run is left as it is, and returns what to print. */
const LOOKS = {
  async survey({ reader, config, options }) {
    const { revision, paths } = config.repository;
    const commit = await commitOf(reader, options.option("--revision") ?? revision);
    const areas = await surveySource({ reader, commit, rules: paths });
    const number = (value, what) => `${value} ${what}${value === 1 ? "" : "s"}`;
    const count = (what) => areas.reduce((sum, area) => sum + area[what], 0);
    const rules = paths.length ? `The path rules select ${count("matched")} of them.` : "No path rules are set yet.";
    return formatStageReport(success(`Survey at ${commit}: ${number(count("files"), "file")} in ${number(areas.length, "area")}. ${rules} No file's content was read.`)) + "\n" + formatSurvey(areas);
  },
  async status({ reader, config, cwd }) {
    const { extract } = await readPublished(cwd, { local: config.localMode });
    if (!extract) throw new InputError("There is no approved export to compare with the source. Use survey to see what the source holds.");
    const { url, revision, paths } = config.repository, before = extract.manifest;
    if (before.source.url !== url) throw new InputError("The approved export is of another address. Restore repository.url in confluence-import.json.");
    const { approved, head, counts } = await compareWithSource({ reader, before, rules: paths, head: await commitOf(reader, revision) });
    const behind = Object.values(counts).some(Boolean);
    return formatStageReport(success(behind ? `The extract is behind: ${counts.added} added, ${counts.changed} changed, ${counts.removed} removed among the selected paths.` : "The extract is up to date: no selected path differs.", [
      `Approved: ${approved.commit} (${approved.date})`, `Head: ${head.commit} (${head.date})`,
      ...(canonicalJson(before.rules) === canonicalJson(paths) ? [] : ["The path rules differ from the approved export's, so the counts include paths that the rules bring in or leave out"]),
    ], behind ? "To bring the extract up to date, the team runs start" : null));
  },
};

async function commitOf(reader, revision) {
  const commit = await reader.resolve(revision);
  if (!commit) throw new InputError(`${displayField(revision)} is not a branch, tag or commit`);
  return commit;
}

async function lookCommand({ command, cwd, config, env, args }) {
  try {
    const options = readOptions(args, cwd);
    const reader = await openSource({ cwd, env, url: config.repository.url, fresh: true, purpose: command });
    return await LOOKS[command]({ reader, config, cwd, options });
  } finally {
    removeClone(cwd, command);
  }
}

/** The group repository on GitHub, named by the environment or by the checkout's remote. */
async function githubFor({ cwd, env }) {
  const origin = await createGit({ cwd }).run("remote", "get-url", "origin").catch(() => "");
  const repo = env.GITHUB_REPOSITORY || /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(origin)?.[1];
  if (!repo) throw new HelperError("Cannot tell which GitHub repository this is. Set GITHUB_REPOSITORY to owner/name.");
  return createGh({ repo });
}

async function publishCommand({ cwd, config, progress, env, gh, options }) {
  const git = createGit({ cwd }), replace = options.option("--replace"), openReader = () => openRun({ progress, cwd, env });
  if (config.localMode) {
    if (replace !== null) throw new InputError("Local mode opens no pull request, so there is none to replace. Run publish without --replace.");
    return publishRepositoryExportLocally({ cwd, git, config, progress, openReader });
  }
  gh ??= await githubFor({ cwd, env });
  const info = await gh.api(gh.repoPath("")).catch(() => { throw new HelperError("Could not read the group repository on GitHub. Check your sign-in with gh auth status."); });
  return publishRepositoryExport({ cwd, git, gh, config, progress, defaultBranch: info?.default_branch ?? "main", openReader, replace });
}

/** Opens the run that the pull request under review was published from, so that review comments can be applied to it (B41). Nothing is saved until the source can be read. */
async function resumeFromPullRequest({ cwd, config, progress, env, gh }) {
  if (config.localMode) throw new InputError(`Local mode opens no pull request to carry on from. To change a local export, check out ${REPOSITORY_EXPORT_BRANCH} and use start or correct there.`);
  if (progress.run?.status === "open") throw new InputError("A run is open in this checkout. Publish or abandon it before carrying on from the pull request.");
  const { progress: record, configText, number, headSha } = await loadRunUnderReview({ cwd, gh: gh ?? await githubFor({ cwd, env }), published: await readPublished(cwd) });
  const { url, revision, rules: paths } = record.run;
  if (url !== config.repository.url) throw new InputError("The pull request is of another source address. Restore repository.url in confluence-import.json.");
  const result = await startRun({ cwd, env, config: { ...config, repository: { ...config.repository, revision, paths } }, revision: null, progress: record });
  if (result.refused) throw new InputError(result.refused);
  saveRepositoryProgress(cwd, record);
  if (configText !== null) writeFileSync(join(cwd, GROUP_CONFIG_FILE), configText);
  const report = success(`Carried on from pull request #${number}, which stays as it is until the team asks to replace it.`,
    configText === null ? [] : [`The repository settings in ${GROUP_CONFIG_FILE} are the pull request's now. Publishing puts them back`],
    `Apply the review comments: steer the facts that this run added, and use correct for facts of the approved export. Then run publish --replace ${headSha}`);
  return formatStageReport(report) + "\n" + formatStageReport(runReport(result)) + "\n" + formatRepositoryResume(record);
}

/**
 * The repository export's command line: `node scripts/repository-export.mjs <command> [options]`. Every command first checks the settings, then access, and stops with a stage report and exit 2 when either fails (B5, B24).
 * Commands in this increment: survey, status, preflight, start, resume, stop, abandon, next-batch, show, done, offer, steer, gap, find-references, correct, withhold, confirm and publish.
 * Local mode ("localMode": true in confluence-import.json, never a fallback) runs every command without GitHub and without asking a remote of the group repository: the published extract is the one at HEAD, and publish commits to a local branch (B11).
 * @param {{argv: string[], cwd: string, env: Record<string, string|undefined>, gh?: object, stdout?: {write(t: string): unknown}, now?: () => Date}} options Context; gh, stdout and now are injectable for tests.
 * @returns {Promise<number>} 0 done, 1 refused or invalid input, 2 could not run. Every stop ends in a stage report (B49), apart from an unknown command, which prints the usage.
 */
export async function main({ argv, cwd, env, gh, stdout, now }) {
  stdout ??= process.stdout;
  const [command, ...args] = argv;
  if (!COMMANDS.includes(command)) {
    removeClone(cwd);
    stdout.write(USAGE);
    return 2;
  }
  const write = (text) => {
    if (scanText(text).length) throw new HelperError("A secret was suspected in the output. Nothing was shown.");
    stdout.write(text);
  };
  const report = (result) => {
    write(formatStageReport(result));
    return result.outcome === "succeeded" ? 0 : 2;
  };
  const looks = Object.hasOwn(LOOKS, command);
  let keep = looks;
  try {
    const config = loadGroupConfig(cwd);
    // A survey comes before the team has chosen paths or recorded anything.
    const missing = missingRepositoryPreconditions(config).filter((each) => command !== "survey" || /^(?:exportSource|repository\.url)\b/.test(each));
    if (missing.length) return report(preconditionReport(missing));

    const { url } = config.repository;
    const git = createSourceGit({ env, url });
    const access = await checkAccess({ git, url, cwd });
    if (!access.ok) return report(noAccessReport({ url, detail: access.detail }));

    if (looks) {
      write(await lookCommand({ command, cwd, config, env, args }));
      return 0;
    }
    if (command === "preflight") {
      const code = report(preflight({ config }));
      keep = true;
      return code;
    }
    if (command === "stop") return report(success("Stopped. Progress has been kept."));
    if (command === "abandon") {
      await discardRun(cwd);
      return report(success("The unfinished run was abandoned."));
    }
    const options = readOptions(args, cwd);
    const progress = loadRepositoryProgress(cwd);
    const changes = Object.hasOwn(CHANGES, command);
    if (command === "resume" && options.flag("--from-pull-request")) {
      write(await resumeFromPullRequest({ cwd, config, progress, env, gh }));
      keep = true;
      return 0;
    }
    if (command !== "start" && !changes && progress.run?.status !== "open") throw new InputError("No open run. Use start.");
    if (!["start", "resume"].includes(command)) {
      const difference = progress.run?.status === "open" ? selectionDifference(config, progress) : null;
      if (difference) throw new InputError(difference);
      if (command === "publish") {
        const result = await publishCommand({ cwd, config, progress, env, gh, options });
        write(formatStageReport(result.report));
        const over = result.published || result.ended === true;
        keep = !over;
        return over ? 0 : 1;
      }
      const context = { command, progress, cwd, config, env, options };
      if (changes) {
        write(await changeCommand(context));
        keep = true;
        return 0;
      }
      const { text, code } = Object.hasOwn(DRAFTING, command) ? await draftCommand(context) : { text: await batchCommand(context), code: 0 };
      write(text);
      keep = true;
      return code;
    }
    const published = progress.run?.status === "open" ? null : await startingPoint({ cwd, config });
    const revision = command === "start" ? options.option("--revision") : null;
    const result = await startRun({ cwd, config, env, revision, progress, published });
    if (result.refused) throw new InputError(result.refused);
    write(formatStageReport(runReport(result)) + (result.started ? "" : "\n" + formatRepositoryResume(result.progress)));
    keep = true;
    return 0;
  } catch (error) {
    if (error instanceof ConfigError) {
      const problems = error.problems.map((problem) => problem.startsWith("confluence-import.json is not valid JSON:")
        ? "confluence-import.json is not valid JSON." : problem);
      return report(preconditionReport(problems.map((problem) => scanText(problem).length ? "Unsafe configuration value." : problem)));
    }
    // Every other stop ends in a stage report too (B49), and never shows text in which a secret is suspected.
    if (error instanceof InputError && !scanText(error.message).length) {
      stdout.write(formatStageReport(stopReport(error.message)));
      return 1;
    }
    const failure = describeFailure(error);
    stdout.write(formatStageReport(stopReport(scanText(failure).length ? null : failure, { named: error instanceof HelperError })));
    return 2;
  } finally {
    if (!keep) removeClone(cwd);
  }
}


if (isProgram(import.meta.url)) {
  process.exitCode = await main({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env });
}
