#!/usr/bin/env node
// The import-vocabulary helper CLI (C11): the rules the Copilot skill must not decide for itself. It checks
// the preconditions before reading content/, offers and steers TermProposals, records ambiguities and
// questions, and saves the ExtractionProgress after every change so a new session resumes from disk.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createGh } from "./import/lib/gh.mjs";
import { createGit } from "./import/lib/git.mjs";
import { isDivisionDerived, loadGroupConfig, sourcesOf } from "./import/lib/group-config.mjs";
import { isProgram } from "./import/lib/is-program.mjs";
import { REPOSITORY_MANIFEST_PATH } from "./import/lib/repository-manifest.mjs";
import { checkExtractionPreconditions } from "./import/extract/preflight.mjs";
import { loadProgress, saveProgress } from "./import/extract/progress.mjs";
import { markPagesDone, nextBatch, pageCounts } from "./import/extract/batches.mjs";
import { loadEvidence, otherEvidenceNote, readsExtract } from "./import/extract/evidence.mjs";
import { offerProposals } from "./import/extract/proposals.mjs";
import { applySteering } from "./import/extract/steering.mjs";
import { RETURNED_OPERATIONS, decideReturned, describeReturned, returnedFirst } from "./import/extract/returned.mjs";
import { addAmbiguity, addQuestion, closeAmbiguity, closeQuestion } from "./import/extract/questions.mjs";
import { formatResume, resumeSummary } from "./import/extract/resume.mjs";
import { checkNamespaceAvailability, readLocalDivisionCatalog } from "./import/extract/namespace-check.mjs";
import { DECISIONS_FILES } from "./import/lib/decision-files.mjs";
import { createStageReport, emitStageReport } from "./import/lib/stage-report.mjs";
import { publishVocabulary, VOCABULARY_BRANCH } from "./import/extract/vocabulary-pr.mjs";
import { loadKit } from "./import/extract/vocabulary-writer.mjs";
import { checkDeclaredNamespace, vocabularyNames } from "./import/gate/vocabulary-checks.mjs";
import { carryEvidence, carrySourceTerms } from "./import/lib/evidence-carrier.mjs";
import { setGraphPlan } from "./import/extract/graph-plan.mjs";
import { secretInInput, withoutSecrets } from "./import/lib/published-text.mjs";
import { parseToolingManifest, TOOLING_MANIFEST_FILE } from "./import/lib/tooling-manifest.mjs";

const PHASE = "Vocabulary";
const USAGE = `Usage: node scripts/import-vocabulary.mjs <command> [options]
Commands: namespace-check | preflight | resume | next-batch [--size n] | offer --file <json> | steer --file <json> | done --pages <p1,p2>
          ambiguity --file <json> | close-ambiguity --id <a-n> --kind decided|deferred --text <t>
          question --file <json> | close-question --id <q-n> --kind resolved|deferred --text <t>
          graph-plan --value planned|skipped | publish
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

/**
 * The branch a local-mode publish would have targeted: the current branch, or, when a later round runs on import/vocabulary itself, main (master when only that exists).
 * @param {import("./import/lib/git.mjs").Git} git Wrapper on the group checkout.
 * @returns {Promise<string>} The branch name.
 */
async function localDefaultBranch(git) {
  const current = await git.run("rev-parse", "--abbrev-ref", "HEAD");
  if (current !== VOCABULARY_BRANCH) return current;
  const exists = (name) => git.run("rev-parse", "--verify", "--quiet", `refs/heads/${name}`).then(() => true, () => false);
  return !(await exists("main")) && (await exists("master")) ? "master" : "main";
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
 * The namespace-check command (B65, B85): reports each target division's result, and any of the group's own declarations outside its namespace, through a stage report.
 * In local mode each division is a local checkout, read from <path>/dist/catalog.json, and gh is null.
 * @returns {Promise<number>} 1 on a clash or an own-declaration problem, 2 when the namespace is empty, 0 otherwise.
 */
async function namespaceCheck({ config, gh, repo, cwd, stdout, env }) {
  const emit = (fields) => emitStageReport(createStageReport({ stage: "Namespace check", ...fields }), { stdout, env });
  if (!config.namespace) {
    emit({ outcome: "failed", summary: "namespace is empty in confluence-import.json, so there is nothing to check.", nextAction: "Set the group namespace in confluence-import.json", role: "owner team" });
    return 2;
  }
  const own = await ownDeclarationProblems(cwd, config.namespace);
  const result = await checkNamespaceAvailability({
    namespace: config.namespace, divisions: config.divisions, repo,
    ...(config.localMode ? { readCatalog: (division) => readLocalDivisionCatalog(cwd, division) } : { gh }),
  });
  const results = result.status === "checked" ? result.results : [];
  const clash = results.some((r) => r.result === "clash");
  const unavailable = results.some((r) => r.result === "unavailable");
  const failed = clash || own.length > 0;
  const summary = result.status === "unchecked"
    ? result.message
    : `Checked ${config.namespace} against ${results.length} target division catalog${results.length === 1 ? "" : "s"}. The check is advisory and reserves nothing.`;
  emit({
    outcome: failed ? "failed" : unavailable ? "pending" : "succeeded",
    summary,
    affected: [...results.map((r) => `${r.division}: ${r.result} — ${r.detail}`), ...own],
    ...(failed ? { nextAction: "Choose another namespace in confluence-import.json, or agree it with the division stewards", role: "owner team" }
      : unavailable ? { nextAction: "Retry when the catalog can be read", role: "owner team" } : {}),
  });
  return failed ? 1 : 0;
}

/**
 * The group's own declarations checked against its namespace (B85, B66), when the ontology kit and its Turtle are present.
 * Until the first vocabulary is published, docs/ontology.ttl holds the /init-repo baseline's terms under the baseline's default prefix. Publish points that prefix at the group's namespace, so the terms are checked as publish would leave them.
 * @param {string} cwd Group repository root.
 * @param {string} namespace The group's namespace.
 * @returns {Promise<string[]>} Problems; none when there is no kit or no Turtle.
 */
async function ownDeclarationProblems(cwd, namespace) {
  const configPath = join(cwd, "ontology.config.json");
  if (!existsSync(configPath) || !existsSync(join(cwd, "scripts/owl-ontology.mjs"))) return [];
  const kit = await loadKit(cwd);
  const kitConfig = JSON.parse(readFileSync(configPath, "utf8"));
  const ttlFile = join(cwd, kit.ttlPathFor(kitConfig.ontologyPath));
  if (!existsSync(ttlFile)) return [];
  const text = readFileSync(ttlFile, "utf8");
  const published = existsSync(join(cwd, DECISIONS_FILES.Vocabulary));
  const ttlText = published ? text : text.replace(/^@prefix\s+:\s*<[^>]*>/m, () => `@prefix : <${namespace}>`);
  return checkDeclaredNamespace({ ttlText, namespace, kitNamespace: kitConfig.namespaceUri, parseTurtle: kit.parseTurtle });
}

/** The terms in the checkout's vocabulary, when the ontology kit and its Turtle are there. */
async function checkoutNames(cwd, namespace) {
  const configPath = join(cwd, "ontology.config.json");
  if (!existsSync(configPath)) return { declared: [], reused: [] };
  const { ttlPathFor, parseTurtle } = await loadKit(cwd);
  const ttlFile = join(cwd, ttlPathFor(JSON.parse(readFileSync(configPath, "utf8")).ontologyPath));
  return vocabularyNames({ ttlText: existsSync(ttlFile) ? readFileSync(ttlFile, "utf8") : null, parseTurtle, namespace });
}

/**
 * Brings the record up to the export in this checkout (ADR 0014): a session may hold accepted terms that were not merged when the export ran. It changes nothing twice, and nothing where there is no repository export.
 * @returns {Promise<boolean>} Whether the record changed.
 */
async function catchUp({ cwd, config, progress, extract }) {
  if (!extract) return false;
  const { ontology } = extract.manifest;
  const names = ontology ? await checkoutNames(cwd, config.namespace) : { declared: [], reused: [] };
  const results = [carryEvidence({ progress, extract }), carrySourceTerms({ progress, ...names, ontology, previous: null, descriptions: null })];
  return results.some(({ changed }) => changed);
}

/**
 * CLI used by the import-vocabulary skill: `node scripts/import-vocabulary.mjs <command> [options]`.
 * In a division-derived group, content/_repository/ is never read and returned is not offered (B40).
 * Commands:
 * - namespace-check: the advisory check of the namespace against the target divisions' catalogs (B65, B85); it needs no preflight
 * - preflight
 * - resume
 * - returned, only with a repository export: the terms that an export returned for review, with their causes and evidence (B36, B65)
 * - next-batch [--size n] [--skip-returned] (default 10); refused while terms wait for review, unless the team puts them off with --skip-returned
 * - offer --file <json array>
 * - steer --file <json op>; for a returned term also confirm, amend, reuse and drop-returned (B36)
 * - done --pages <comma-separated paths>
 * - ambiguity --file <json>
 * - close-ambiguity --id <a-n> --kind decided|deferred --text <t>
 * - question --file <json>
 * - close-question --id <q-n> --kind resolved|deferred --text <t>
 * - graph-plan --value planned|skipped: records the owner team's Graph decision in confluence-import.json when Graph is offered (B84); it needs no preflight
 * - publish: writes and validates the vocabulary, then opens the Vocabulary pull request (B67, B68)
 *
 * A --file path is read from the group checkout, unless it is absolute.
 * Local mode ("localMode": true in confluence-import.json, never a fallback) runs every command without gh: divisions are local checkouts, the Export precondition is each source's export commit in HEAD's history, and publish commits import/vocabulary without pushing or opening a pull request. A later round, such as one for a late-found page, runs on import/vocabulary, where the earlier round's progress is.
 * Every command except namespace-check, graph-plan and preflight first runs the preflight and stops with exit 2 before reading content/ when it fails (B19). Each state-changing command saves progress before printing its JSON result (Q5). With a repository export, a command first brings the record up to the export in the checkout, and returns the terms that it affects (B35, B65).
 * @param {{argv: string[], cwd: string, env: Record<string, string|undefined>, gh?: import("./import/lib/gh.mjs").Gh, stdout?: {write(t: string): unknown}}} options Context.
 * @returns {Promise<number>} 0 done, 1 refused or invalid input, 2 preconditions failed or an error.
 */
export async function main({ argv, cwd, env, gh, stdout = process.stdout }) {
  const [command, ...rest] = argv;
  const option = (name) => {
    const index = rest.indexOf(name);
    if (index === -1) return null;
    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--")) throw new InputError(`${name} needs a value`);
    return value;
  };
  const required = (name) => option(name) ?? (() => { throw new InputError(`${command} needs ${name}`); })();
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
  const COMMANDS = ["namespace-check", "preflight", "resume", ...(exportsRepository ? ["returned"] : []), "next-batch", "offer", "steer", "done", "ambiguity", "close-ambiguity", "question", "close-question", "graph-plan", "publish"];
  if (!COMMANDS.includes(command)) {
    stdout.write(USAGE + (exportsRepository ? RETURNED_USAGE : ""));
    return 2;
  }

  try {
    const config = loadGroupConfig(cwd);
    const local = config.localMode;
    const repo = gh ? null : env.GITHUB_REPOSITORY ?? (await ghRepoFromGit(cwd));
    if (!local && !gh && !repo) throw new Error("cannot tell which GitHub repository this is; set GITHUB_REPOSITORY=owner/name");
    const ghClient = local ? null : gh ?? createGh({ repo });

    if (command === "namespace-check") return await namespaceCheck({ config, gh: ghClient, repo: repo ?? ghClient?.repo ?? null, cwd, stdout, env });
    if (command === "graph-plan") {
      const toolingPath = join(cwd, TOOLING_MANIFEST_FILE);
      if (!existsSync(toolingPath)) throw new InputError(`${TOOLING_MANIFEST_FILE} is missing, so this repository was not bootstrapped`);
      const result = setGraphPlan({ cwd, value: required("--value"), tooling: parseToolingManifest(readFileSync(toolingPath, "utf8")) });
      print(result);
      return "refused" in result ? 1 : 0;
    }

    const missing = await checkExtractionPreconditions({ config, gh: ghClient, git: createGit({ cwd }), phase: PHASE });
    if (command === "preflight") {
      const note = otherEvidenceNote(cwd, config);
      print({ ready: missing.length === 0, missing, ...(note ? { note } : {}) });
      return missing.length ? 2 : 0;
    }
    if (missing.length) {
      stdout.write(`import-vocabulary: extraction cannot start; nothing in content/ was read.\n${missing.map((m) => `- ${m}`).join("\n")}\n`);
      return 2;
    }

    // A division-derived extract is never evidence for a term (B40, ADR 0019), so it is neither required nor read.
    const divisionDerived = isDivisionDerived(config);
    if (!divisionDerived && !sourcesOf(config).includes("confluence") && !existsSync(join(cwd, REPOSITORY_MANIFEST_PATH))) {
      throw new Error(`${REPOSITORY_MANIFEST_PATH} is not in this checkout: pull the approved export first`);
    }
    const clean = (value, where) => {
      const problem = sourcesOf(config).includes("repository") ? secretInInput(value, where) : null;
      if (problem) throw new InputError(problem);
      return value;
    };
    const readInput = () => clean(readJson("--file"), "the file");
    const readText = () => clean(required("--text"), "--text");
    // A record may hold text that a rule suspects only now.
    const safe = (value) => (sourcesOf(config).includes("repository") ? withoutSecrets(value) : value);
    const evidence = await loadEvidence(cwd, { skipExtract: divisionDerived });
    const { manifest, extract, gaps } = evidence;
    const ontology = extract?.manifest.ontology ?? null;
    const lineCount = lineCounter(cwd);
    const progress = loadProgress(cwd, PHASE);
    if (await catchUp({ cwd, config, progress, extract })) saveProgress(cwd, progress);
    const outcome = (result) => {
      const refused = "refused" in result || (result.rejected?.length ?? 0) > 0;
      if (!("refused" in result)) saveProgress(cwd, progress);
      print(safe(result));
      return refused ? 1 : 0;
    };

    switch (command) {
      case "resume": {
        const { done, total } = pageCounts({ evidence, progress });
        const summary = safe(resumeSummary(progress, total, done));
        print({ ...summary, markdown: formatResume(summary) });
        return 0;
      }
      case "returned":
        print(safe(describeReturned({ progress, extract })));
        return 0;
      case "next-batch": {
        const waiting = returnedFirst(progress, "term");
        if (waiting && !rest.includes("--skip-returned")) throw new InputError(waiting);
        const size = Number(option("--size") ?? 10);
        if (!Number.isInteger(size) || size < 1) throw new InputError("--size must be a whole number of at least 1");
        print(nextBatch({ manifest, extract, progress, size }));
        return 0;
      }
      case "offer":
        return outcome(offerProposals(progress, readInput(), gaps, lineCount, ontology));
      case "steer": {
        const op = readInput();
        if (!extract || !RETURNED_OPERATIONS.includes(op?.op)) return outcome(applySteering(progress, op, gaps, lineCount, ontology));
        return outcome(decideReturned(progress, op, { gaps, lineCount, ontology, claims: Object.values(loadProgress(cwd, "Graph").accepted) }));
      }
      case "done": {
        const paths = required("--pages").split(",").map((p) => p.trim()).filter(Boolean);
        try {
          markPagesDone(progress, paths, manifest, extract);
        } catch (error) {
          throw new InputError(error.message);
        }
        saveProgress(cwd, progress);
        const { done, total } = pageCounts({ evidence, progress });
        print({ pagesDone: done, totalPages: total });
        return 0;
      }
      case "ambiguity":
        return outcome(addAmbiguity(progress, readInput(), gaps));
      case "close-ambiguity":
        return outcome(closeAmbiguity(progress, required("--id"), { kind: required("--kind"), text: readText() }));
      case "question":
        return outcome(addQuestion(progress, readInput(), gaps));
      case "close-question":
        return outcome(closeQuestion(progress, required("--id"), { kind: required("--kind"), text: readText() }));
      case "publish": {
        const git = createGit({ cwd });
        const repoName = repo ?? ghClient?.repo ?? config.group.slug;
        let defaultBranch;
        if (local) {
          defaultBranch = env.DEFAULT_BRANCH ?? await localDefaultBranch(git);
        } else {
          const info = await ghClient.api(ghClient.repoPath("")).catch(() => null);
          defaultBranch = env.DEFAULT_BRANCH ?? info?.default_branch ?? "main";
          await git.run("fetch", "origin", defaultBranch).catch(() => {});
        }
        const result = await publishVocabulary({
          cwd, git, gh: ghClient, config, progress, defaultBranch,
          repoUrl: `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${repoName}`,
        });
        emitStageReport(result.report, { stdout, env });
        return result.published ? 0 : 1;
      }
      default:
        return 2;
    }
  } catch (error) {
    stdout.write(`import-vocabulary: ${error.message}\n`);
    return error instanceof InputError ? 1 : 2;
  }
}

if (isProgram(import.meta.url)) {
  process.exitCode = await main({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env });
}
