// Publishing the reviewed vocabulary (C11, B67, B68): validated before any GitHub call, then committed on
// import/vocabulary with its decisions and progress, and proposed in the Vocabulary pull request.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { canonicalJson } from "../lib/canonical-json.mjs";
import { createStageReport } from "../lib/stage-report.mjs";
import { APPROVAL_SCOPE_HEADING, VOCABULARY_APPROVAL_SCOPE, VOCABULARY_FACTS_NOTE } from "../lib/handoff-wording.mjs";
import { fingerprintLine, prFingerprint } from "../lib/fingerprint.mjs";
import { findOpenPhasePr, phaseBranchProblem } from "../lib/phase-branch.mjs";
import { secretsToPublish } from "../lib/published-text.mjs";
import { codeSpan, displayField } from "../lib/safe-text.mjs";
import { byReturnedId, carryEvidence } from "../lib/evidence-carrier.mjs";
import { returnedSections } from "../lib/extract-report.mjs";
import { extractAtRevision, loadExtract } from "../lib/extract-store.mjs";
import { loadKit } from "../lib/ontology-kit.mjs";
import { loadPhaseIssues, phaseMarker } from "../gate/tracking.mjs";
import { withoutSecret } from "../gate/extract-checks.mjs";
import { checkSourceTerms, localTriples, vocabularyNames } from "../gate/vocabulary-checks.mjs";
import { PROGRESS_FILES, saveProgress } from "./progress.mjs";
import { DECISIONS_FILES, approvedExportRevision, buildVocabularyDecisions } from "./decisions.mjs";
import { affectedTerms, validateVocabulary, writeVocabulary } from "./vocabulary-writer.mjs";
import { graphPlanProblem } from "./graph-plan.mjs";
import { renderGraphView } from "./graph-view.mjs";
import { GROUP_CONFIG_FILE, sourcesOf } from "../lib/group-config.mjs";
import { isDelivered, parseToolingManifest, TOOLING_MANIFEST_FILE } from "../lib/tooling-manifest.mjs";

/** The branch the Vocabulary pull request is opened from. */
export const VOCABULARY_BRANCH = "import/vocabulary";

/**
 * Finds the open pull request whose head is VOCABULARY_BRANCH in this repository.
 * @param {import("../lib/gh.mjs").Gh} gh The wrapper.
 * @returns {Promise<{number: number, headSha: string}|null>} The pull request, or null.
 */
export const findOpenVocabularyPr = (gh) => findOpenPhasePr({ gh, branch: VOCABULARY_BRANCH });

/**
 * Says why VOCABULARY_BRANCH cannot take this round's commit, or null when it can, as phaseBranchProblem does.
 * @param {import("../lib/git.mjs").Git} git Wrapper on the group checkout.
 * @returns {Promise<string|null>} The reason, or null.
 */
export const vocabularyBranchProblem = (git) => phaseBranchProblem({ git, branch: VOCABULARY_BRANCH, round: "vocabulary" });

/** A Markdown link to a cited page at a revision, with its line range when given, and the fact when it rests on one. */
function pageLink(citation, repoUrl, revision) {
  const url = `${repoUrl}/blob/${revision}/${citation.path}`;
  if (!citation.lines) return `[${citation.path}](${url})`;
  const [a, b] = citation.lines;
  return `[${citation.fact ? `${citation.fact}, ` : ""}${citation.path} lines ${a}–${b}](${url}#L${a}-L${b})`;
}

const restsOnFact = (decision) => decision.evidenceBasis.some(({ fact }) => fact);

/** What the body says a term means: its definition, or the source's term that it reuses. */
function meaningText(decision, definitions) {
  if (!decision.reuses) return definitionText(decision, definitions);
  // The address comes from the source. A plain web address needs no code span and stays a link.
  const address = /^https?:\/\/[\w./#~-]+$/.test(decision.reuses) ? decision.reuses : codeSpan(decision.reuses);
  return `reused from ${address}, which keeps its only definition.`;
}

/** A term's definition in the body, as a code span. It repeats a page's or the owner team's words, so GitHub must read nothing in it as a mention, a closing keyword or a heading. */
function definitionText(decision, definitions) {
  const text = definitions[decision.term] ?? "";
  return text && codeSpan(text);
}

// GitHub refuses a body of more than 65,536 characters.
const MOST_CHARACTERS = 65536;
// How much to show of each term once the whole list does not fit: less of each definition before fewer terms.
const SIZES = [{ terms: Infinity, characters: 200 }, { terms: Infinity, characters: 60 }, { terms: 400, characters: 60 }, { terms: 200, characters: 60 }];

/** The list of terms without its links, for a body that would be too long with them. */
function shortList(decisions, definitions, { terms, characters }) {
  const meaning = (decision) => {
    if (decision.reuses) return meaningText(decision, definitions);
    const text = definitions[decision.term] ?? "";
    return codeSpan(text.length > characters ? `${text.slice(0, characters)}…` : text);
  };
  const rest = decisions.length - terms;
  return [
    `The evidence for each term is in ${DECISIONS_FILES.Vocabulary}, because the links would make this text too long.\n`,
    ...decisions.slice(0, terms).map((d) => `- **${d.term}**: ${meaning(d)}`),
    ...(rest > 0 ? [`- and ${rest} more terms, in ${DECISIONS_FILES.Vocabulary}`] : []),
  ].join("\n");
}

/**
 * The Vocabulary pull request body (B67): the phase marker, the closing line (left out when there is no sub-issue, as in local mode), the export revision, one line per term with its definition as a code span, or the address of the source's term it reuses, and its supporting pages linked at the export revision, and the approval scope, with VOCABULARY_FACTS_NOTE when a term rests on a fact. Terms that the team removed, and terms that still wait for review, have a section each when there are any (B36). When GitHub would refuse the body for its length, the links go, then the ends of long definitions, then the last terms; the decisions file holds them all.
 * @param {{decisions: import("./decisions.mjs").VocabularyDecision[], definitions: Record<string, string>, phaseIssue: number|null, exportRevision: string, repoUrl: string, fingerprint?: string, removed?: {name: string, reason: string}[], waiting?: import("../lib/evidence-carrier.mjs").ReturnedItem[]}} input Decisions, definitions by term, the Vocabulary sub-issue, the export revision, the repository URL, when known the AI fingerprint for the footer, the terms removed since the last round (default none) and those that wait for review (default none).
 * @returns {string} Markdown.
 */
export function renderVocabularyPrBody({ decisions, definitions, phaseIssue, exportRevision, repoUrl, fingerprint, removed = [], waiting = [] }) {
  const terms = decisions.map((d) => `- **${d.term}**: ${meaningText(d, definitions)} Supporting pages: ${d.evidenceBasis.map((c) => pageLink(c, repoUrl, exportRevision)).join(", ")}`);
  const bodyOf = (list) => `${[
    phaseMarker("Vocabulary"),
    ...(phaseIssue ? [`Closes #${phaseIssue}`] : []),
    "## Reviewed vocabulary",
    `Export revision: \`${exportRevision.slice(0, 7)}\``,
    list || "None.",
    ...returnedSections({ phase: "Vocabulary", removed, waiting }),
    `${APPROVAL_SCOPE_HEADING}\n\n${VOCABULARY_APPROVAL_SCOPE}`,
    ...(decisions.some(restsOnFact) ? [VOCABULARY_FACTS_NOTE] : []),
    ...(fingerprint ? [fingerprintLine(fingerprint)] : []),
  ].join("\n\n")}\n`;
  const whole = bodyOf(terms.join("\n"));
  if (whole.length <= MOST_CHARACTERS) return whole;
  const shorter = SIZES.map((size) => bodyOf(shortList(decisions, definitions, size)));
  return shorter.find((body) => body.length <= MOST_CHARACTERS) ?? shorter.at(-1);
}

/** The returned terms that no vocabulary can be published with: the source's ontology dropped them, or defines them too (B65). */
function blockingTerms(progress) {
  const blocks = ({ sourceTerm }) => ["dropped", "clash"].includes(sourceTerm?.change);
  return waitingTerms(progress).filter(({ causes }) => causes.some(blocks)).map(({ name, causes }) => `${displayField(name)}: ${causes.find(blocks).reason}`);
}

const waitingTerms = (progress) => Object.values(progress.returnedForReview ?? {}).sort(byReturnedId);

/** Whether the checkout's vocabulary declares a term that the team has not retired. */
async function declaresOthers({ cwd, namespace, retired }) {
  const { ttlPathFor, parseTurtle } = await loadKit(cwd);
  const file = join(cwd, ttlPathFor(JSON.parse(readFileSync(join(cwd, "ontology.config.json"), "utf8")).ontologyPath));
  return existsSync(file) && vocabularyNames({ ttlText: readFileSync(file, "utf8"), parseTurtle, namespace }).declared.some((name) => !retired.includes(name));
}

/** The terms that the published vocabulary has and this one has not, with why the team let them go. */
function removedTerms({ before, progress }) {
  const accepted = Object.values(progress.accepted), names = new Set(accepted.map(({ canonicalName }) => canonicalName));
  const why = (name) => Object.values(progress.dropped).findLast((term) => term.canonicalName === name)?.reason
    ?? (accepted.filter(({ synonyms }) => synonyms?.includes(name)).map(({ canonicalName }) => `It is ${canonicalName} now.`)[0] ?? "The team gave the term another name.");
  return [...new Set([...before.declared, ...before.reused.map(({ name }) => name)])].filter((name) => progress.retiredNames.includes(name) && !names.has(name)).sort().map((name) => ({ name, reason: why(name) }));
}

/**
 * What the approved repository export says against this vocabulary: a misuse of the source's own terms (B43, B44), a term whose fact the export does not hold, or an export newer than the checkout, whose changes the team has not seen.
 * A term that waits may rest on a fact that has gone since it was published; one on a fact that never was cannot.
 */
async function sourceProblems({ cwd, git, exportRevision, ttlPath, namespace, accepted, progress }) {
  const extract = await loadExtract(extractAtRevision(git, exportRevision));
  const ttlText = readFileSync(join(cwd, ttlPath), "utf8");
  const triples = localTriples({ ttlText, triples: (await loadKit(cwd)).parseTurtle(ttlText), namespace });
  const missing = accepted.flatMap(({ canonicalName, supportingPages }) => supportingPages
    .filter(({ fact }) => fact && !extract?.facts.has(fact) && !(fact.slice(1) < extract?.manifest.nextFact))
    .map(({ fact }) => `${canonicalName} rests on ${displayField(fact)}, which the approved export does not hold.`));
  const newer = extract && carryEvidence({ progress: structuredClone(progress), extract }).changed
    ? ["The approved export is newer than the one in this checkout, and it changes the evidence of this vocabulary. Pull the default branch, and decide what it returns before you publish."] : [];
  return [...checkSourceTerms({ triples, namespace, ontology: extract?.manifest.ontology ?? null }), ...missing, ...newer];
}

/**
 * Publishes the vocabulary (B67, B68):
 * 0. When Graph is offered (import/tooling.json), refuse before writing anything until the owner team's GraphPlan is recorded (B84).
 * 1. Write the vocabulary and validate it; on failure stop with a failed report naming the checks and affected terms, leaving the working tree as a draft.
 *    When the group has a source repository, the gate's checks on the source's own terms run here too (B43, B44), every fact that a term rests on must be in the approved export or have gone from it since, and the checkout must hold the approved export's evidence.
 *    Nothing is written while a term waits because the source's ontology dropped it or defines it too (B65). A term that waits for another reason stays as it was published.
 * 2. Write the decisions. When the group has a source repository, stop if the files or the pull request body hold a new suspected secret (B28).
 * 3. Commit the Turtle, the Markdown, ontology.config.json, the progress file, the decisions and, when Graph is offered, confluence-import.json on VOCABULARY_BRANCH. When the group has a rendered view of a published graph, render it again in a second commit (renderGraphView); a graph that the kit refuses is reported and does not stop the vocabulary. Then write the pull request body, and push.
 *    When the files are as the checkout's HEAD has them, nothing is committed: if they are also as the default branch has them, the run stops with a failed report that nothing changed since the last round, and the checkout stays on its branch; otherwise the branch already holds the round, from a publish that stopped before its pull request was open, and the run goes on to the push.
 * 4. Open the pull request with `gh pr create`, its body ending with the AI-Fingerprint footer.
 * A later round, such as one for a late-found page, publishes the same way:
 * - VOCABULARY_BRANCH is created, or moved to HEAD when HEAD already contains it, or committed on when it is checked out. A branch holding a round HEAD does not contain is refused before anything is written.
 * - On GitHub, an open pull request from VOCABULARY_BRANCH is refused after validation, before anything is committed; with none open, the push replaces any remote branch left from an earlier round.
 * In local mode (config.localMode) there is no Vocabulary sub-issue and no GitHub: the decisions cite the last export commit on HEAD rather than on the default branch, step 3 commits without pushing, and step 4 writes the body it would have used and reports the pull request it would have opened instead of opening one.
 * @param {{cwd: string, git: import("../lib/git.mjs").Git, gh: import("../lib/gh.mjs").Gh|null, config: import("../lib/group-config.mjs").GroupConfig, progress: import("./progress.mjs").ExtractionProgressData, defaultBranch: string, repoUrl: string}} input Context; gh is null in local mode.
 * @returns {Promise<{published: boolean, prUrl?: string, bodyFile?: string, report: import("../lib/stage-report.mjs").StageReport}>} The result; in local mode published is true once the branch is committed, with no prUrl, and bodyFile names the drafted pull request body.
 * @throws {Error} When git or gh fails after validation passed.
 */
export async function publishVocabulary({ cwd, git, gh, config, progress, defaultBranch, repoUrl }) {
  const report = (fields) => createStageReport({ stage: "Vocabulary publish", ...fields });
  if (!config.namespace) {
    return { published: false, report: report({ outcome: "failed", summary: "namespace is empty in confluence-import.json, so the vocabulary cannot be written.", nextAction: "Set the group namespace in confluence-import.json, then publish again", role: "owner team" }) };
  }
  const toolingPath = join(cwd, TOOLING_MANIFEST_FILE);
  const tooling = existsSync(toolingPath) ? parseToolingManifest(readFileSync(toolingPath, "utf8")) : null;
  const graphProblem = graphPlanProblem({ tooling, config });
  if (graphProblem) {
    return { published: false, report: report({ outcome: "failed", summary: graphProblem, nextAction: "Ask the owner team whether Graph is planned or skipped for this group, then record it and publish again", role: "owner team" }) };
  }
  const graphOffered = tooling !== null && isDelivered(tooling, "Graph");
  const accepted = Object.values(progress.accepted);
  const blocking = blockingTerms(progress);
  if (blocking.length) {
    return { published: false, report: report({ outcome: "failed", summary: "The source's own ontology changed under terms that the team has not decided yet, so no vocabulary can be published. Nothing was written.", affected: blocking, nextAction: "Decide each term named, as the returned command shows it, then publish again", role: "owner team" }) };
  }
  if (accepted.length === 0 && !progress.retiredNames?.length) {
    return { published: false, report: report({ outcome: "failed", summary: "No term has been accepted, so there is no vocabulary to publish.", nextAction: "Accept terms with the owner team, then publish", role: "owner team" }) };
  }

  if (accepted.length === 0 && !(await declaresOthers({ cwd, namespace: config.namespace, retired: progress.retiredNames }))) {
    return { published: false, report: report({ outcome: "failed", summary: "Every term would go. The ontology kit accepts no vocabulary without a term, so nothing was written.", nextAction: "Accept at least one term with the owner team, then publish", role: "owner team" }) };
  }

  const branchProblem = await vocabularyBranchProblem(git);
  if (branchProblem) {
    return {
      published: false,
      report: report({
        outcome: "failed",
        summary: `${branchProblem} Nothing was written.`,
        nextAction: `Check out ${VOCABULARY_BRANCH} and publish there, or merge it into this branch first; if its pull request has merged, delete the local branch with git branch -D ${VOCABULARY_BRANCH}`,
        role: "owner team",
      }),
    };
  }

  const { ttlPath } = await writeVocabulary({
    cwd, namespace: config.namespace, projectName: config.group.slug,
    accepted: accepted.filter(({ reuses }) => !reuses),
    reused: accepted.filter(({ reuses }) => reuses).map(({ canonicalName, reuses }) => ({ name: canonicalName, namespace: reuses.namespace })),
    retired: progress.retiredNames,
  });
  const validation = await validateVocabulary({ cwd });
  if (!validation.ok) {
    return {
      published: false,
      report: report({
        outcome: "failed",
        summary: "The vocabulary failed validation, so no pull request was opened. The draft is in the working tree for review.",
        affected: [...validation.failures.map((f) => f.check), ...affectedTerms(validation.failures).map((name) => `term ${name}`)],
        nextAction: "Decide with the owner team how to resolve the failing check, then publish again",
        role: "owner team",
      }),
    };
  }

  const local = config.localMode === true;
  const phaseIssue = local ? null : (await loadPhaseIssues(gh)).Vocabulary;
  if (!local && !phaseIssue) {
    return { published: false, report: report({ outcome: "failed", summary: "The repository has no Vocabulary sub-issue, so the pull request would close nothing.", nextAction: "Create the tracking issues with the confluence-import bootstrap, then publish again", role: "operator" }) };
  }
  const openPr = local ? null : await findOpenVocabularyPr(gh);
  if (openPr) {
    return {
      published: false,
      report: report({
        outcome: "failed",
        summary: `Vocabulary pull request #${openPr.number} from ${VOCABULARY_BRANCH} is still open, so another round cannot be published yet. The draft is in the working tree.`,
        nextAction: `Finish the review of pull request #${openPr.number} (merge or close it), then publish again`,
        role: "owner team",
      }),
    };
  }
  // The remote default branch is what reviewers merged; a local branch may be behind it.
  const base = await git.run("rev-parse", "--verify", "--quiet", `origin/${defaultBranch}`).then(() => `origin/${defaultBranch}`, () => defaultBranch);
  // In local mode nothing is reviewed or merged, so the export the owner team worked from is the one on HEAD.
  const exportRevision = await approvedExportRevision(git, local ? "HEAD" : base);
  const fromRepository = sourcesOf(config).includes("repository");
  const misuse = fromRepository ? await sourceProblems({ cwd, git, exportRevision, ttlPath, namespace: config.namespace, accepted, progress }) : [];
  if (misuse.length) {
    return {
      published: false,
      report: report({
        outcome: "failed",
        summary: "The vocabulary does not agree with the approved export of the source repository, so no pull request was opened. The draft is in the working tree for review.",
        affected: misuse,
        nextAction: "Decide with the owner team how to resolve each one, then publish again",
        role: "owner team",
      }),
    };
  }
  const record = buildVocabularyDecisions({ accepted, exportRevision });
  const decisionsFile = join(cwd, DECISIONS_FILES.Vocabulary);
  mkdirSync(dirname(decisionsFile), { recursive: true });
  writeFileSync(decisionsFile, canonicalJson(record));
  saveProgress(cwd, progress);

  const before = progress.retiredNames ? vocabularyNames({ ttlText: await git.show(base, ttlPath), parseTurtle: (await loadKit(cwd)).parseTurtle, namespace: config.namespace }) : null;
  const removed = before ? removedTerms({ before, progress }) : [], waiting = waitingTerms(progress);
  const definitions = Object.fromEntries(accepted.map((t) => [t.canonicalName, t.definition]));
  const bodyWith = (fingerprint) => renderVocabularyPrBody({ decisions: record.decisions, definitions, phaseIssue: phaseIssue?.number ?? null, exportRevision, repoUrl, fingerprint, removed, waiting });
  if (fromRepository) {
    const paths = [ttlPath, "docs/ontology.md", PROGRESS_FILES.Vocabulary, DECISIONS_FILES.Vocabulary];
    const found = await secretsToPublish({ cwd, git, base, paths, body: bodyWith() });
    if (found.length) {
      return {
        published: false,
        report: report({
          outcome: "failed",
          summary: "A secret is suspected in what would be published, so nothing was committed. The value is not shown.",
          affected: found,
          nextAction: "Take the value out of the term or question that holds it, then publish again",
          role: "owner team",
        }),
      };
    }
  }

  const kitConfig = "ontology.config.json";
  const configChanged = (await git.run("status", "--porcelain", "--", kitConfig)) !== "";
  const published = [ttlPath, "docs/ontology.md", PROGRESS_FILES.Vocabulary, DECISIONS_FILES.Vocabulary, ...(configChanged ? [kitConfig] : []), ...(graphOffered ? [GROUP_CONFIG_FILE] : [])];
  // After a publish that stopped before its pull request was open, the checkout already holds this round's commit, and Git would refuse an empty one.
  const changed = (await git.run("status", "--porcelain", "--", ...published)) !== "";
  const same = (...args) => git.run("diff", "--quiet", ...args).then(() => true, () => false);
  if (!changed && await same(base, "HEAD", "--", ...published)) {
    return {
      published: false,
      report: report({
        outcome: "failed",
        summary: "Nothing changed since the last round, so nothing was committed and no pull request was opened.",
        nextAction: "Steer the terms with the owner team, then publish again",
        role: "owner team",
      }),
    };
  }
  await git.run("checkout", "-B", VOCABULARY_BRANCH);
  await git.run("add", ...published);
  if (changed) await git.run("commit", "-m", "import(vocabulary): reviewed vocabulary for review");
  const view = await renderGraphView({ cwd, git });
  const viewNote = view.rendered ? " The view of the published graph was rendered again to match; no claim changed." : "";
  const viewProblem = view.problem === null ? [] : [withoutSecret(`The view of the published graph could not be rendered again, so the ontology kit's check fails until the graph is put right: ${view.problem}`)];
  // The body is written before the push, so that it is there when the push or the pull request fails.
  const fingerprint = await prFingerprint({ cwd, base, head: "HEAD" });
  const bodyFile = resolve(cwd, await git.run("rev-parse", "--git-path", "vocabulary-pr-body.md"));
  writeFileSync(bodyFile, bodyWith(fingerprint));
  // No pull request is open from the branch, so a remote branch left from an earlier round is replaced.
  if (!local) await git.run("push", "--force", "-u", "origin", VOCABULARY_BRANCH);
  const terms = `${accepted.length} accepted term${accepted.length === 1 ? "" : "s"}`;
  if (local) {
    return {
      published: true,
      bodyFile,
      report: report({
        outcome: "succeeded",
        summary: `Committed ${terms} on ${VOCABULARY_BRANCH} against Export revision ${exportRevision.slice(0, 7)}. Local mode: nothing was pushed and no pull request was opened. It would have opened "Import: Vocabulary" from ${VOCABULARY_BRANCH} into ${defaultBranch}, with the body in ${bodyFile}.${fromRepository ? " The result is for inspection and is not approved." : ""}${viewNote}`,
        outputs: [VOCABULARY_BRANCH, bodyFile],
        affected: viewProblem,
        nextAction: `Review the terms and their evidence on ${VOCABULARY_BRANCH}`,
        role: "owner team",
      }),
    };
  }
  const prUrl = (await gh.run(["pr", "create", "--repo", gh.repo, "--base", defaultBranch, "--head", VOCABULARY_BRANCH, "--title", "Import: Vocabulary", "--body-file", bodyFile])).trim();
  return {
    published: true,
    prUrl,
    report: report({
      outcome: "succeeded",
      summary: `Published ${terms} on ${VOCABULARY_BRANCH} against Export revision ${exportRevision.slice(0, 7)}.${viewNote}`,
      outputs: [prUrl],
      affected: [...waiting.map(({ name }) => `${displayField(name)} still waits for review, and stays as it was published`), ...viewProblem],
      nextAction: "Review the terms and their evidence, then approve the Vocabulary pull request",
      role: "owner team",
    }),
  };
}
