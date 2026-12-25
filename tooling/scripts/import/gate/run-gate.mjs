// The ImportGate runner (C9, ADR 0003). It runs from the pull request's base commit and reads the head
// only as data, so a pull request cannot change the checks it is judged by.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigError, GROUP_CONFIG_FILE, isDivisionDerived, parseGroupConfig, sourcesOf } from "../lib/group-config.mjs";
import { parseToolingManifest, TOOLING_MANIFEST_FILE } from "../lib/tooling-manifest.mjs";
import { parseManifest, MANIFEST_PATH } from "../lib/confluence-manifest.mjs";
import { loadPhaseIssues, phaseStatus } from "./tracking.mjs";
import { checkOnePhaseClosed, closingIssueNumbers, identifyPhase } from "./identify.mjs";
import { checkPhaseOrder } from "./order.mjs";
import { checkExport, exportRevision } from "./export-checks.mjs";
import { checkFixedSelection } from "./selection-check.mjs";
import { changeOverview, findReplacement, renderExportSummary } from "./summary.mjs";
import { checkFactEvidence, checkGroupNamespace, checkKitStatements, checkSourceTerms, checkVocabulary, factDecisions, localTriples, vocabularyNames } from "./vocabulary-checks.mjs";
import { loadKit } from "../lib/ontology-kit.mjs";
import { describeMasterListSource, loadDivisionNamespace, loadMasterList } from "../lib/master-list.mjs";
import { findGraphManifest, graphFilesAt, loadGraphKit } from "../lib/graph-kit.mjs";
import { DECLARATION_FILE } from "../lib/division-relationships.mjs";
import { CLAIMS_FILE_NAME, checkGraphRelationships, graphSourceNote } from "./graph-checks.mjs";
import { isDelivered } from "../lib/tooling-manifest.mjs";
import { checkClaimsUnchanged } from "./claims-unchanged.mjs";
import { checkGraphDecision } from "./graph-decision.mjs";
import { checkJoin } from "./join-checks.mjs";
import { MEMBERSHIP_FILE } from "../lib/division-relationships.mjs";
import { scanText } from "../lib/content-scanner.mjs";
import { extractAtRevision, loadExtract } from "../lib/extract-store.mjs";
import { DECISIONS_FILES } from "../lib/decision-files.mjs";
import { byReturnedId, carryEvidence } from "../lib/evidence-carrier.mjs";
import { PROGRESS_FILES, recordAt } from "../lib/extraction-records.mjs";
import { addedSecrets } from "../lib/published-text.mjs";
import { EXTRACT_FOLDER, REPOSITORY_MANIFEST_PATH, parseRepositoryManifest } from "../lib/repository-manifest.mjs";
import { displayField } from "../lib/safe-text.mjs";
import { readReusedTerms } from "../lib/reused-terms.mjs";
import { checkExportCompletion, checkExtractUntouched, exportSourceOf } from "./export-source.mjs";
import { checkExtractChanges, checkTermsCarried } from "./extract-change-checks.mjs";
import { checkExtract, describeSecrets, mergedManifestReader, secretProblems, withoutSecret } from "./extract-checks.mjs";
import { renderExtractChanges, renderExtractSummary } from "./extract-summary.mjs";
import { checkRepositorySettings } from "./repository-settings.mjs";
import { checkDivisionExport } from "./division-checks.mjs";
import { checkDivisionPin } from "./division-pin.mjs";
import { checkLoopGuard } from "./loop-guard.mjs";
import { NODE_INDEX_PATH } from "../lib/division-evidence.mjs";
import { REVIEW_PATH } from "../lib/division-review.mjs";

/**
 * @typedef {object} PhaseCheckContext
 * @property {import("../lib/gh.mjs").Gh} gh Wrapper.
 * @property {import("../lib/git.mjs").Git} git Wrapper on the base checkout.
 * @property {string} cwd Base checkout.
 * @property {string} baseSha Base commit.
 * @property {string} headSha Head commit.
 * @property {string} mergeBase The merge base of the base and the head.
 * @property {string[]} changedFiles Every path that the pull request changes since the merge base; a rename gives both names.
 * @property {"confluence"|"repository"|"both"} exportSource The sources that the group config names at the base or at the head, so that a pull request cannot drop one to pass.
 * @property {boolean} closesExport Whether the pull request closes the Export sub-issue.
 * @property {string} repoUrl Repository web URL.
 * @property {import("../lib/group-config.mjs").GroupConfig|null} headConfig Head config, or null when unreadable.
 * @property {import("../lib/group-config.mjs").GroupConfig|null} startConfig The config at the merge base, or null when unreadable.
 * @property {import("../lib/group-config.mjs").GroupConfig|null} baseConfig The config in the base checkout, or null when unreadable.
 * @property {import("../lib/tooling-manifest.mjs").ToolingManifest} tooling Base tooling manifest.
 * @property {Partial<Record<string, import("./tracking.mjs").PhaseIssue>>} phaseIssues Phase issues.
 * @property {string[]} labels Pull request labels.
 * @property {string|null} body Pull request body.
 */

// What a repository export always publishes outside content/_repository/.
const EXPORT_RECORD = "import/repository-progress.json";

const COUNT_CHANGED = `This pull request changes confluence.expectedPageCount in ${GROUP_CONFIG_FILE}. The gate compares the export with the count on the base branch, so set the space admin's count in a pull request of its own and merge that first.`;

/** The checks of a Confluence Export pull request. The expected page count is the base branch's (B5, ADR 0003), so that the pull request cannot set the number it is compared with. */
async function checkConfluenceExport(ctx) {
  const text = await ctx.git.show(ctx.headSha, MANIFEST_PATH);
  if (text === null) return { problems: [`${MANIFEST_PATH} is missing at the head commit.`], notes: [], sections: [] };
  let manifest;
  try {
    manifest = parseManifest(text);
  } catch (error) {
    return { problems: [`${MANIFEST_PATH} does not parse at the head commit: ${error.message}`], notes: [], sections: [] };
  }
  if (!ctx.headConfig) return { problems: [`${GROUP_CONFIG_FILE} is missing or invalid at the head commit.`], notes: [], sections: [] };
  if (!ctx.headConfig.confluence) return { problems: [`${GROUP_CONFIG_FILE} has no confluence section at the head commit, so this group has no Confluence export to check.`], notes: [], sections: [] };
  const revision = await exportRevision(ctx.git, ctx.headSha);
  const count = (config) => config?.confluence?.expectedPageCount ?? null;
  const files = new Set((await ctx.git.run("ls-tree", "-r", "-z", "--name-only", ctx.headSha, "--", "content")).split("\0").filter(Boolean));
  const result = checkExport({ manifest, config: ctx.baseConfig, labels: ctx.labels, body: ctx.body, exportRevision: revision, files });
  // Compared with the merge base, so that a count which merged after the branch began is not held against it.
  const problems = [...(count(ctx.startConfig) === count(ctx.headConfig) ? [] : [COUNT_CHANGED]), ...result.problems], { notes } = result;
  const sections = [renderExportSummary(manifest)];
  const replacement = await findReplacement(ctx.git, ctx.baseSha, ctx.headSha);
  if (replacement) sections.push(await changeOverview({ git: ctx.git, ...replacement, repoUrl: ctx.repoUrl }));
  return { problems, notes, sections };
}

/** The vocabulary that the pull request started from: its files, and the names it declares and reuses. They are needed only when a source ontology is in play. */
async function startingVocabulary({ git, cwd, mergeBase, startConfig }, ontologies) {
  let ontologyPath = "docs/ontology.md";
  try {
    ontologyPath = JSON.parse(await git.show(mergeBase, "ontology.config.json")).ontologyPath ?? ontologyPath;
  } catch {
    // Without a config that can be read, the kit's default place is left.
  }
  const ttlPath = ontologyPath.replace(/\.md$/, ".ttl"), vocabularyFiles = [ttlPath, ontologyPath];
  if (!ontologies.some(Boolean)) return { vocabularyFiles, declared: [], reused: [] };
  const { parseTurtle } = await loadKit(cwd);
  return { vocabularyFiles, ...vocabularyNames({ ttlText: await git.show(mergeBase, ttlPath), parseTurtle, namespace: startConfig?.namespace ?? "" }) };
}

/**
 * What an export changed in what was published when its branch began, and whether it carried everything that rests on that (B33, B35, B65).
 * claimsCompared says that checkPublishedGraph compared the accepted claims of the two Graph records; without it they are compared here.
 * @returns {Promise<{problems: string[], summary: string}>} The problems, and the changes for the job summary.
 */
async function checkAgainstPublished(ctx, after, { claimsCompared = false } = {}) {
  const { git, baseSha, headSha, mergeBase, changedFiles } = ctx;
  const folderAt = (revision) => git.run("rev-parse", "--verify", "--quiet", `${revision}:${EXTRACT_FOLDER}`).catch(() => null);
  const outdated = await folderAt(mergeBase) !== await folderAt(baseSha);
  let summary = "";
  const problems = outdated ? ["Another export was approved after this branch began, so this one does not follow it. Abandon it and export again."] : [];
  try {
    const before = await loadExtract(extractAtRevision(git, mergeBase));
    const [baseRecord, headRecord] = [await recordAt(git, mergeBase, "Vocabulary"), await recordAt(git, headSha, "Vocabulary")];
    const [baseGraphRecord, headGraphRecord] = [await recordAt(git, mergeBase, "Graph"), await recordAt(git, headSha, "Graph")];
    // What merged after the branch began rests on published facts too.
    const progresses = [headRecord, headGraphRecord, await recordAt(git, baseSha, "Vocabulary"), await recordAt(git, baseSha, "Graph")];
    problems.push(...checkExtractChanges({ before, after, progresses }));
    summary = renderExtractChanges({ before, after, returned: [headRecord, headGraphRecord].flatMap((record) => Object.values(record?.returnedForReview ?? {}).sort(byReturnedId)) });
    const previousOntology = before?.manifest.ontology ?? null;
    const vocabulary = await startingVocabulary(ctx, [after.manifest.ontology, previousOntology]);
    problems.push(...checkTermsCarried({ changedFiles, baseRecord, headRecord, baseGraphRecord, headGraphRecord, after, previousOntology, claimsCompared, ...vocabulary }));
  } catch (error) {
    problems.push(`The export cannot be compared with what is published: ${error.message}.`);
  }
  // An earlier round may have published a text that newer rules suspect. Only what this pull request adds is its own (B69).
  const records = async (revision) => {
    const texts = new Map();
    for (const path of Object.values(PROGRESS_FILES)) texts.set(path, (await git.show(revision, path)) ?? "");
    return texts;
  };
  return { summary, problems: [...problems.map(withoutSecret), ...describeSecrets(addedSecrets(await records(headSha), await records(mergeBase)))] };
}

/**
 * Whether a repository export left the published claims alone (B66). It compares with the merge base, so that a graph which merged meanwhile is not held against the pull request.
 * @returns {Promise<{problems: string[], compared: boolean}>} The problems, none when no graph was published; and whether checkClaimsUnchanged compared the Graph records' accepted claims, which it does not when there is no published claims file to compare.
 */
async function checkPublishedGraph({ git, cwd, headSha, mergeBase, changedFiles }) {
  const uncompared = (...problems) => ({ problems, compared: false });
  let settings = null;
  try {
    settings = JSON.parse(await git.show(mergeBase, "ontology.config.json")).sourceGraph ?? null;
  } catch {
    // A group without the kit, or with a config that cannot be read, has no source graph.
  }
  if (!settings?.root) return uncompared();
  const claimsPath = `${settings.root}/${CLAIMS_FILE_NAME}`;
  const [before, after] = [await git.show(mergeBase, claimsPath), await git.show(headSha, claimsPath)];
  if (before === null) return after === null ? uncompared() : uncompared("An export publishes no claim, but this one adds the published graph's claims file.");
  if (after === null) return uncompared("The published graph's claims file is missing at the head commit.");
  try {
    const kit = await loadGraphKit(cwd);
    const { path: manifestPath } = findGraphManifest({ cwd, root: settings.root, kit });
    const blocks = (text, path) => (text === null ? [] : kit.parseGraphTurtle(text, path).blocks);
    const side = async (revision, claims) => ({ claims: blocks(claims, claimsPath), manifest: blocks(await git.show(revision, manifestPath), manifestPath), record: await recordAt(git, revision, "Graph") });
    const changedGraphFiles = changedFiles.filter((path) => path.startsWith(`${settings.root}/`) && path.endsWith(".ttl"));
    const problems = checkClaimsUnchanged({ base: await side(mergeBase, before), head: await side(headSha, after), changedGraphFiles, manifestPath, claimsPath });
    if (changedFiles.includes(DECLARATION_FILE)) problems.push(`An export changes no published claim, but ${DECLARATION_FILE} changed.`);
    return { problems: problems.map(withoutSecret), compared: true };
  } catch (error) {
    return uncompared(withoutSecret(`The published graph cannot be compared with what was approved: ${error.message}.`));
  }
}

/** What a head config that mixes a division source with a repository export says is wrong (B3), in the parser's own words. */
function sourceMixProblems(headConfigText) {
  if (headConfigText === null) return [];
  try {
    parseGroupConfig(headConfigText);
    return [];
  } catch (error) {
    if (!(error instanceof ConfigError)) return [];
    return error.problems.filter((problem) => problem.startsWith("repository: a group with division evidence") || problem.startsWith("divisionEvidence: only the ExportSource values"));
  }
}

/** The checks of a division Export pull request (ADR 0017, ADR 0018). Neither the division nor the source is read. */
async function checkDivisionExportPr(ctx) {
  const { git, headSha, mergeBase, headConfig, body } = ctx;
  const problems = [];
  if (!isDivisionDerived(headConfig)) problems.push(`${GROUP_CONFIG_FILE} does not name a division source at the head commit, so this group has no division export.`);
  const extracted = extractAtRevision(git, headSha);
  const files = new Map();
  for (const path of [...await extracted.list(), NODE_INDEX_PATH, REVIEW_PATH, ...ctx.changedFiles.filter((each) => each === GROUP_CONFIG_FILE)]) {
    const text = await git.show(headSha, path);
    if (text !== null) files.set(path, text);
  }
  files.set("the pull request body", body ?? "");
  let extract = null;
  try {
    extract = await loadExtract(extracted);
    if (!extract) problems.push("content/_repository/ is missing at the head commit.");
  } catch (error) {
    problems.push(withoutSecret(error.message), ...secretProblems(files));
  }
  if (!extract) return { problems, notes: [], sections: [] };
  problems.push(...await checkExtract({ extract, files, mergedManifests: mergedManifestReader(git, ctx.baseSha), accounting: "division" }));
  problems.push(...checkDivisionExport({
    extract, settings: headConfig?.divisionEvidence ?? null, body, nodeIndexText: await git.show(headSha, NODE_INDEX_PATH), reviewText: await git.show(headSha, REVIEW_PATH),
  }).map(withoutSecret));
  const folderAt = (revision) => git.run("rev-parse", "--verify", "--quiet", `${revision}:${EXTRACT_FOLDER}`).catch(() => null);
  // A pull request that only moves the DivisionPin leaves the extract as published (B35), so it has no change list to check.
  if (await folderAt(mergeBase) !== await folderAt(headSha)) {
    const compared = await checkAgainstPublished(ctx, extract);
    problems.push(...compared.problems);
  }
  return { problems, notes: [], sections: [renderExtractSummary({ extract, investigationReference: "" })] };
}

/** The checks of a repository Export pull request (B17, B33, B66). The source is never read. */
async function checkRepositoryExport(ctx) {
  const { git, headSha, headConfig } = ctx;
  const problems = [], sections = [];
  if (!headConfig) problems.push(`${GROUP_CONFIG_FILE} is missing or invalid at the head commit.`);
  else if (!sourcesOf(headConfig).includes("repository")) problems.push(`${GROUP_CONFIG_FILE} does not name a source repository at the head commit, so this group has no repository export.`);

  const extracted = extractAtRevision(git, headSha);
  const files = new Map();
  for (const path of [...await extracted.list(), EXPORT_RECORD, ...ctx.changedFiles.filter((each) => each === GROUP_CONFIG_FILE)]) {
    const text = await git.show(headSha, path);
    if (text !== null) files.set(path, text);
  }
  files.set("the pull request body", ctx.body ?? "");
  const graph = await checkPublishedGraph(ctx);
  problems.push(...graph.problems);
  let extract = null;
  try {
    extract = await loadExtract(extracted);
    if (!extract) problems.push("content/_repository/ is missing at the head commit.");
  } catch (error) {
    problems.push(withoutSecret(error.message), ...secretProblems(files));
  }
  if (extract) {
    problems.push(...await checkExtract({ extract, files, mergedManifests: mergedManifestReader(git, ctx.baseSha) }));
    const compared = await checkAgainstPublished(ctx, extract, { claimsCompared: graph.compared });
    problems.push(...compared.problems);
    const summary = [renderExtractSummary({ extract, investigationReference: headConfig?.investigationReference ?? "" }), ...(compared.summary ? [compared.summary] : [])].join("\n\n");
    sections.push(scanText(summary).length ? "### Repository export\n\nThe details are not shown, because they would repeat a suspected secret." : summary);
  }
  return { problems, notes: [], sections };
}

/** Checks the facts that the head's decisions rest on against the extract at their Export revision, which must have merged (B8). */
async function checkDecisionFacts({ git, baseSha, headSha }, headRecord) {
  const path = DECISIONS_FILES.Vocabulary;
  const text = await git.show(headSha, path);
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    return [`${path} is not valid JSON at the head commit.`];
  }
  if (!factDecisions(record).length) return [];
  const revision = String(record.exportRevision);
  const merged = /^[0-9a-f]{40,64}$/.test(revision) && await git.run("merge-base", "--is-ancestor", revision, baseSha).then(() => true, () => false);
  if (!merged) return [`${path} names an Export revision that is not on the base branch.`];
  return checkFactEvidence({ record, extract: await loadExtract(extractAtRevision(git, revision)), waiting: Object.values(headRecord?.returnedForReview ?? {}) });
}

/**
 * What an export that merged after a Vocabulary or Graph branch began did to the branch's terms or claims (ADR 0014). They may merge: the next session returns them, and a trace shows the change already. So this is told and does not fail.
 */
async function outdatedEvidence({ git, baseSha }, headRecord, phase) {
  const extract = headRecord && await loadExtract(extractAtRevision(git, baseSha));
  if (!extract) return [];
  const progress = structuredClone(headRecord);
  return carryEvidence({ progress, extract }).returned.map((id) => progress.returnedForReview[id]).map(({ name, causes }) => (
    `${displayField(name)} rests on ${causes.map(({ fact }) => displayField(String(fact))).join(", ")}, which the approved export has superseded or removed. It can merge, and the next import-${phase.toLowerCase()} session returns it for review.`));
}

/** The suspected secrets that a pull request adds to the files it changes, or holds in its body (B28). */
async function newSecrets({ git, baseSha, headSha, changedFiles, body }) {
  const files = new Map(), before = new Map();
  for (const path of changedFiles) {
    files.set(path, (await git.show(headSha, path)) ?? "");
    before.set(path, (await git.show(baseSha, path)) ?? "");
  }
  files.set("the pull request body", body ?? "");
  return describeSecrets(addedSecrets(files, before));
}

/**
 * The Graph checks for a group with a source repository: no new suspected secret (B28), and a note for each claim whose evidence a later export changed.
 * @returns {Promise<{problems: string[], notes: string[]}>} The result.
 */
async function checkSourceGraph(ctx) {
  if (!sourcesOf(ctx).includes("repository")) return { problems: [], notes: [] };
  const problems = await newSecrets(ctx), notes = [];
  try {
    notes.push(...await outdatedEvidence(ctx, await recordAt(ctx.git, ctx.headSha, "Graph"), "Graph"));
  } catch (error) {
    problems.push(`The evidence of the claims cannot be compared with the approved export: ${error.message}.`);
  }
  return { problems: problems.map(withoutSecret), notes: notes.map(withoutSecret) };
}

/**
 * The Vocabulary checks for a group with a source repository (B28, B43, B44). The manifest is the one on the base branch: it is the approved one, and an export that merged after this branch began counts too.
 * @returns {Promise<{problems: string[], notes: string[]}>} The result.
 */
async function checkSourceVocabulary(ctx, { ttlText, ttlPath, kit }) {
  const { git, baseSha, headSha, headConfig: { namespace } } = ctx;
  const triples = localTriples({ ttlText, triples: kit.parseTurtle(ttlText), namespace });
  const fromRepository = sourcesOf(ctx).includes("repository");
  if (!fromRepository && !readReusedTerms(triples).length) return { problems: [], notes: [] };
  const problems = [];
  const manifestText = await git.show(baseSha, REPOSITORY_MANIFEST_PATH);
  try {
    const ontology = manifestText === null ? null : parseRepositoryManifest(manifestText).ontology;
    problems.push(...checkSourceTerms({ triples, namespace, ontology }));
  } catch (error) {
    problems.push(`${REPOSITORY_MANIFEST_PATH} on the base branch cannot be read: ${error.message}`);
  }
  if (!fromRepository) return { problems: problems.map(withoutSecret), notes: [] };
  const notes = [];
  let headRecord = null;
  try {
    headRecord = await recordAt(git, headSha, "Vocabulary");
    notes.push(...await outdatedEvidence(ctx, headRecord, "Vocabulary"));
  } catch (error) {
    problems.push(`The evidence of the vocabulary cannot be compared with the approved export: ${error.message}.`);
  }
  problems.push(...checkKitStatements({ ttlText, kit, ttlPath }), ...await checkDecisionFacts(ctx, headRecord));
  return { problems: [...problems.map(withoutSecret), ...await newSecrets(ctx)], notes: notes.map(withoutSecret) };
}

/**
 * The phase-specific checks, keyed by phase: Export, Vocabulary, Graph and Join.
 * Export tells the two sources apart by what the pull request changes, runs that source's checks, compares a repository export with the one it follows (B33) and with the published graph, whose claims it may not change (B66), and lets the pull request complete the phase only when the other source's export is at the base (B6).
 * Vocabulary loads the ontology kit from the base checkout, so the gate parses with the kit at base. It keeps the terms of the source's own ontology defined only there (B43, B44). When Graph is offered it also checks the Graph decision against the primary division's master list (B84).
 * Graph resolves each relationship in the head's claims file, and in every other Turtle file of the graph, by the division's rules against the list at the division's current commit, checks the relationship-name declaration, and names the commit it read (B31, ADR 0007, ADR 0008). In a group with a source repository it also refuses a new suspected secret (B28). It runs neither the kit's source graph check nor a refresh-record check: the kit's source-graph-check workflow does both.
 * Join reads the head membership file, Turtle and kit config like the Vocabulary check, and checks them against the head group config (B42, B66).
 * @type {Record<string, (ctx: PhaseCheckContext) => Promise<{problems: string[], notes: string[], sections: string[]}>>}
 */
export const PHASE_CHECKS = {
  async Export(ctx) {
    const { git, baseSha, exportSource, closesExport } = ctx;
    const which = exportSourceOf(ctx);
    if (which.problem) return { problems: [which.problem], notes: [], sections: [] };
    const result = await (which.source === "division" ? checkDivisionExportPr(ctx) : which.source === "repository" ? checkRepositoryExport(ctx) : checkConfluenceExport(ctx));
    const extractAtBase = (await git.show(baseSha, REPOSITORY_MANIFEST_PATH)) !== null;
    const baseHas = { confluence: (await git.show(baseSha, MANIFEST_PATH)) !== null, repository: extractAtBase, division: extractAtBase };
    result.problems.push(...checkExportCompletion({ source: which.source, exportSource, closesExport, baseHas }));
    return result;
  },
  async Vocabulary(ctx) {
    if (!ctx.headConfig) return { problems: [`${GROUP_CONFIG_FILE} is missing or invalid at the head commit.`], notes: [], sections: [] };
    let kit;
    try {
      kit = await loadKit(ctx.cwd);
    } catch (error) {
      return { problems: [`${error.message} on the base branch, so the Vocabulary cannot be checked.`], notes: [], sections: [] };
    }
    const kitText = await ctx.git.show(ctx.headSha, "ontology.config.json");
    let kitConfig = null;
    try {
      kitConfig = kitText === null ? null : JSON.parse(kitText);
    } catch {
      kitConfig = null;
    }
    const ttlPath = kit.ttlPathFor(kitConfig?.ontologyPath ?? "docs/ontology.md");
    const ttlText = await ctx.git.show(ctx.headSha, ttlPath);
    const { problems, notes } = checkVocabulary({ config: ctx.headConfig, ttlText, kitConfig, parseTurtle: kit.parseTurtle, tooling: ctx.tooling, ttlPath });
    if (ttlText !== null && ctx.headConfig.namespace) {
      const source = await checkSourceVocabulary(ctx, { ttlText, ttlPath, kit });
      problems.push(...source.problems);
      notes.push(...source.notes);
    }
    const graphDelivered = isDelivered(ctx.tooling, "Graph");
    if (graphDelivered) {
      const masterList = ctx.headConfig.graph === "planned" ? await loadMasterList({ gh: ctx.gh, division: ctx.headConfig.divisions[0], tooling: ctx.tooling }) : { available: false };
      problems.push(...checkGraphDecision({ graphDelivered, graph: ctx.headConfig.graph, masterList }));
      if (masterList.available) notes.push(`Read the RelationshipMasterList from ${describeMasterListSource(masterList.source)}.`);
    }
    return { problems, notes, sections: [] };
  },
  async Graph(ctx) {
    if (!ctx.headConfig) return { problems: [`${GROUP_CONFIG_FILE} is missing or invalid at the head commit.`], notes: [], sections: [] };
    let kit;
    let graphKit;
    try {
      kit = await loadKit(ctx.cwd);
      graphKit = await loadGraphKit(ctx.cwd);
    } catch (error) {
      return { problems: [`${error.message} on the base branch, so the Graph cannot be checked.`], notes: [], sections: [] };
    }
    const notes = [];
    const division = ctx.headConfig.divisions[0];
    const masterList = await loadMasterList({ gh: ctx.gh, division, tooling: ctx.tooling });
    let divisionNamespace = { unavailable: "the RelationshipMasterList could not be read" };
    if (masterList.available) {
      divisionNamespace = await loadDivisionNamespace({ gh: ctx.gh, division, commit: masterList.source.commit });
      notes.push(graphSourceNote(masterList.source));
    }
    const kitText = await ctx.git.show(ctx.headSha, "ontology.config.json");
    let kitConfig = null;
    try {
      kitConfig = kitText === null ? null : JSON.parse(kitText);
    } catch {
      kitConfig = null;
    }
    const root = kitConfig?.sourceGraph?.root ?? "docs/source-knowledge-graph";
    const claimsPath = `${root}/${CLAIMS_FILE_NAME}`;
    const claimsTtl = await ctx.git.show(ctx.headSha, claimsPath);
    const otherFiles = [];
    for (const path of (await graphFilesAt(ctx.git, ctx.headSha, root)).filter((each) => each !== claimsPath)) otherFiles.push({ path, text: (await ctx.git.show(ctx.headSha, path)) ?? "" });
    const declarationText = await ctx.git.show(ctx.headSha, DECLARATION_FILE);
    const ttlText = await ctx.git.show(ctx.headSha, kit.ttlPathFor(kitConfig?.ontologyPath ?? "docs/ontology.md"));
    const vocabularyNames = ttlText === null ? [] : [...new Set(kit.parseTurtle(ttlText)
      .filter((triple) => triple.predicate === "a" && triple.object === "owl:Class" && triple.subject.startsWith(":"))
      .map((triple) => triple.subject.slice(1)))];
    let problems;
    try {
      problems = checkGraphRelationships({
        claimsTtl, otherFiles, declarationText, vocabularyNames, namespace: kitConfig?.namespaceUri ?? "", masterList, divisionNamespace,
        parseGraphTurtle: graphKit.parseGraphTurtle,
      });
    } catch (error) {
      problems = [`The import's claims file does not parse at the head commit: ${error.message}`];
    }
    const source = await checkSourceGraph(ctx);
    return { problems: [...problems, ...source.problems], notes: [...notes, ...source.notes], sections: [] };
  },
  async Join(ctx) {
    if (!ctx.headConfig) return { problems: [`${GROUP_CONFIG_FILE} is missing or invalid at the head commit.`], notes: [], sections: [] };
    let kit;
    try {
      kit = await loadKit(ctx.cwd);
    } catch (error) {
      return { problems: [`${error.message} on the base branch, so Join cannot be checked.`], notes: [], sections: [] };
    }
    const kitText = await ctx.git.show(ctx.headSha, "ontology.config.json");
    let kitConfig = null;
    try {
      kitConfig = kitText === null ? null : JSON.parse(kitText);
    } catch {
      kitConfig = null;
    }
    if (!kitConfig) return { problems: ["ontology.config.json is missing or invalid at the head commit."], notes: [], sections: [] };
    const ttlPath = kit.ttlPathFor(kitConfig.ontologyPath ?? "docs/ontology.md");
    const problems = checkJoin({
      membershipText: await ctx.git.show(ctx.headSha, MEMBERSHIP_FILE), config: ctx.headConfig, ttlPath,
      ttlText: await ctx.git.show(ctx.headSha, ttlPath), kitNamespace: kitConfig.namespaceUri, parseTurtle: kit.parseTurtle,
    });
    return { problems, notes: [], sections: [] };
  },
};

/** Renders the gate's job summary. */
function renderSummary({ phase, problems, notes, sections }) {
  const parts = [`## Import gate: ${problems.length ? "failed" : "passed"}`, `Phase: ${phase ?? "none (ordinary pull request)"}`];
  if (problems.length) parts.push(`### Problems\n\n${problems.map((p) => `- ${p}`).join("\n")}`);
  if (notes.length) parts.push(`### Notes\n\n${notes.map((n) => `- ${n}`).join("\n")}`);
  parts.push(...sections);
  return `${parts.join("\n\n")}\n`;
}

/** The DivisionPin's checks, for every pull request of a division-derived group (B56). Whether the first export has merged is read from the base branch, as in settingsProblems. */
async function divisionPinProblems({ git, baseSha, mergeBase, headSha, startConfig, headConfig, changedFiles, divisionExport }) {
  if (!startConfig || !isDivisionDerived(startConfig)) return [];
  const published = (await extractAtRevision(git, baseSha).list()).length > 0;
  const sourceAt = async (revision) => {
    try {
      const text = await git.show(revision, REPOSITORY_MANIFEST_PATH);
      return text === null ? null : parseRepositoryManifest(text).source.url;
    } catch {
      // A manifest that does not parse is named by the export's own checks.
      return null;
    }
  };
  const sources = divisionExport ? { before: await sourceAt(mergeBase), after: await sourceAt(headSha) } : { before: null, after: null };
  return checkDivisionPin({ base: startConfig, head: headConfig, published, divisionExport, reviewChanged: changedFiles.includes(REVIEW_PATH), sources }).map(withoutSecret);
}

/**
 * The head's graph files for the loop guard, parsed with the kit from the base checkout. They are what the division receives, so the guard reads them whatever the records say.
 * @returns {Promise<{graphFiles: {path: string, blocks: object[]}[], problems: string[]}>} The files that parse, and a problem for each one that the guard could not read. Both are empty when the head has no graph.
 */
async function headGraphFiles({ git, cwd, headSha }) {
  let root = "docs/source-knowledge-graph";
  try {
    root = JSON.parse((await git.show(headSha, "ontology.config.json")) ?? "null")?.sourceGraph?.root ?? root;
  } catch {
    // A kit config that cannot be read leaves the kit's default place.
  }
  const paths = typeof root === "string" ? await graphFilesAt(git, headSha, root) : [];
  if (!paths.length) return { graphFiles: [], problems: [] };
  const graphFiles = [], problems = [];
  let kit = null;
  try {
    kit = await loadGraphKit(cwd);
  } catch (error) {
    problems.push(`${error.message} on the base branch, so the loop guard could not check the graph's files.`);
  }
  for (const path of kit ? paths : []) {
    try {
      graphFiles.push({ path, blocks: kit.parseGraphTurtle((await git.show(headSha, path)) ?? "", path).blocks });
    } catch (error) {
      problems.push(`${path} does not parse at the head commit, so the loop guard could not check it: ${error.message}`);
    }
  }
  return { graphFiles, problems };
}

/** The loop guard's problems for the head's records, decisions files and graph files (B41). A record or a graph file that cannot be read is named, because the guard cannot check it. */
async function loopGuardProblems({ git, cwd, headSha }) {
  const records = {}, decisions = {}, problems = [];
  for (const phase of ["Vocabulary", "Graph"]) {
    try {
      records[phase] = await recordAt(git, headSha, phase);
    } catch (error) {
      records[phase] = null;
      problems.push(`${error.message}, so the loop guard could not check it.`);
    }
    const text = await git.show(headSha, DECISIONS_FILES[phase]);
    try {
      decisions[phase] = text === null ? null : JSON.parse(text);
    } catch {
      decisions[phase] = null;
    }
  }
  const graph = await headGraphFiles({ git, cwd, headSha });
  return [...problems, ...graph.problems, ...checkLoopGuard({ records, decisions, graphFiles: graph.graphFiles })].map(withoutSecret);
}

/**
 * What is wrong with the repository settings at the head (B38). They are compared with those at the merge base, so that an export which merged meanwhile with other rules is not held against this pull request.
 * Whether the first export has merged is a fact about the base branch, though: read at the merge base, a branch cut before that export merged could change the address or the rules after it.
 */
async function settingsProblems({ git, baseSha, headSha, startConfig, headConfig, exportsRepository }) {
  if (!startConfig?.repository && !headConfig?.repository) return [];
  const published = (await extractAtRevision(git, baseSha).list()).length > 0;
  let manifest = null;
  try {
    if (exportsRepository) manifest = parseRepositoryManifest((await git.show(headSha, REPOSITORY_MANIFEST_PATH)) ?? "");
  } catch {
    // The extract's own checks name a manifest that does not parse. Without one, no export was made with new settings.
  }
  return checkRepositorySettings({ base: startConfig, head: headConfig, published, manifest }).map(withoutSecret);
}

/**
 * Whether the head keeps the group out of the source's namespace (B44). It runs on every pull request, whatever its phase: the group config's namespace and the kit config's namespaceUri at the head are checked against the source ontology in the approved manifest on the base branch, and in the head's manifest when the pull request changes it.
 * @returns {Promise<string[]>} The problems; none when there is no source ontology.
 */
async function namespaceProblems({ git, baseSha, headSha, headConfig, changedFiles }) {
  const ontologyAt = async (revision) => {
    try {
      const text = await git.show(revision, REPOSITORY_MANIFEST_PATH);
      return text === null ? null : parseRepositoryManifest(text).ontology;
    } catch {
      // A manifest that does not parse is named by the export's own checks, or was already approved.
      return null;
    }
  };
  const ontologies = [await ontologyAt(baseSha), ...(changedFiles.includes(REPOSITORY_MANIFEST_PATH) ? [await ontologyAt(headSha)] : [])];
  if (!ontologies.some(Boolean)) return [];
  let kitNamespace = null;
  try {
    kitNamespace = JSON.parse((await git.show(headSha, "ontology.config.json")) ?? "null")?.namespaceUri ?? null;
  } catch {
    // A kit config that cannot be read has no namespace to compare; the Vocabulary and Join checks name it.
  }
  return checkGroupNamespace({ namespaces: [headConfig?.namespace, typeof kitNamespace === "string" ? kitNamespace : null], ontologies }).map(withoutSecret);
}

/** The sources that either config names, as one ExportSource. */
function namedSources(configs) {
  const sources = new Set(configs.filter(Boolean).flatMap(sourcesOf));
  if (sources.has("division")) return sources.has("confluence") ? "confluence-and-division" : "division";
  return sources.size === 2 ? "both" : [...sources][0] ?? "confluence";
}

/**
 * Runs the gate for one pull request from a base checkout.
 * 1. If import/tooling.json is absent at base, pass with a note.
 * 2. The fixed-selection check runs for every pull request and compares the head with the merge base, so that a selection which changed after the branch began is not held against it, and so do the check for a config that mixes a division source with a repository export (B3), the checks that only an Export pull request changes the repository extract, that the group's namespace is not the source's (B44), and that the repository settings change only with an export made with them (B38), and that the DivisionPin and the owner team's decisions change only in a division Export pull request (B56), and, in a division-derived group, the loop guard on the head's records, decisions files and graph files, whatever the phase (B41).
 * 3. A pull request that closes more than one phase sub-issue fails, whatever its labels, because step 4 checks one phase and merging would complete the others unchecked.
 * 4. For a phase pull request: the order check, then the phase's checks.
 * @param {{prNumber: number, gh: import("../lib/gh.mjs").Gh, git: import("../lib/git.mjs").Git, cwd: string, baseSha: string, headSha: string, repoUrl: string}} options Context.
 * @returns {Promise<{phase: string|null, problems: string[], notes: string[], summary: string}>} The result; summary is Markdown starting "## Import gate: passed" or "## Import gate: failed".
 */
export async function runGate({ prNumber, gh, git, cwd, baseSha, headSha, repoUrl }) {
  const toolingPath = join(cwd, TOOLING_MANIFEST_FILE);
  if (!existsSync(toolingPath)) {
    const notes = [`The import tooling is not installed on the base branch (${TOOLING_MANIFEST_FILE} is absent), so there is nothing to check.`];
    return { phase: null, problems: [], notes, summary: renderSummary({ phase: null, problems: [], notes, sections: [] }) };
  }
  const tooling = parseToolingManifest(readFileSync(toolingPath, "utf8"));
  const basePath = join(cwd, GROUP_CONFIG_FILE);
  const baseConfigText = existsSync(basePath) ? readFileSync(basePath, "utf8") : null;
  const headConfigText = await git.show(headSha, GROUP_CONFIG_FILE);
  const parsed = (text) => {
    try {
      return text === null ? null : parseGroupConfig(text);
    } catch {
      return null;
    }
  };
  const headConfig = parsed(headConfigText);
  const mergeBase = await git.run("merge-base", baseSha, headSha);
  const startConfigText = await git.show(mergeBase, GROUP_CONFIG_FILE);
  const startConfig = parsed(startConfigText), baseConfig = parsed(baseConfigText);
  // Without --no-renames a moved file would show only its new name.
  const changedFiles = (await git.run("diff", "--name-only", "--no-renames", "-z", mergeBase, headSha)).split("\0").filter(Boolean);

  const pr = (await gh.api(gh.repoPath(`/pulls/${prNumber}`))) ?? {};
  const body = pr.body ?? null;
  const labels = (pr.labels ?? []).map((label) => (typeof label === "string" ? label : label.name));
  const phaseIssues = await loadPhaseIssues(gh);
  const closing = await closingIssueNumbers(gh, prNumber);

  const problems = checkFixedSelection({ exportDone: phaseStatus(phaseIssues.Export) === "done", startConfigText, headConfigText });
  if (changedFiles.includes(GROUP_CONFIG_FILE)) problems.push(...sourceMixProblems(headConfigText).map(withoutSecret));
  const notes = [];
  const sections = [];
  const phase = identifyPhase({ body, closing, phaseIssues });
  problems.push(...checkOnePhaseClosed({ closing, phaseIssues }));
  problems.push(...checkExtractUntouched({ phase, changedFiles }));
  problems.push(...await namespaceProblems({ git, baseSha, headSha, headConfig, changedFiles }));
  problems.push(...await settingsProblems({ git, baseSha, headSha, startConfig, headConfig, exportsRepository: phase === "Export" && exportSourceOf({ changedFiles, exportSource: "both" }).source === "repository" }));
  const divisionExport = phase === "Export" && exportSourceOf({ changedFiles, exportSource: namedSources([startConfig, headConfig]) }).source === "division";
  problems.push(...await divisionPinProblems({ git, baseSha, mergeBase, headSha, startConfig, headConfig, changedFiles, divisionExport }));
  if (isDivisionDerived(headConfig)) problems.push(...await loopGuardProblems({ git, cwd, headSha }));
  if (phase) {
    const order = checkPhaseOrder({ phase, tooling, phaseIssues, graph: headConfig?.graph, labels });
    problems.push(...order.problems);
    notes.push(...order.notes);
    const check = PHASE_CHECKS[phase];
    if (check) {
      const result = await check({
        gh, git, cwd, baseSha, headSha, mergeBase, changedFiles, repoUrl, headConfig, startConfig, baseConfig, tooling, phaseIssues, labels, body,
        exportSource: namedSources([baseConfig, headConfig]), closesExport: closing.includes(phaseIssues.Export?.number),
      });
      problems.push(...result.problems);
      notes.push(...result.notes);
      sections.push(...result.sections);
    }
  }
  // The Vocabulary checks name a namespace that is the source's too, so a problem is listed once.
  const unique = [...new Set(problems)];
  return { phase, problems: unique, notes, summary: renderSummary({ phase, problems: unique, notes, sections }) };
}
