// The Vocabulary reader handoff (C10, B75): an accepted term traced to both vocabulary forms at one approved
// revision, to its ReviewDecision, and to each supporting exported page or fact at the Export revision.
import { traceArtefact, describePage } from "./trace.mjs";
import { evidenceState, factEvidence } from "./trace-fact.mjs";
import { DECISIONS_FILES } from "../lib/decision-files.mjs";
import { extractAtRevision, loadExtract } from "../lib/extract-store.mjs";
import { recordAt } from "../lib/extraction-records.mjs";
import { REUSED_PREFIX, reusedTermNote } from "../lib/reused-terms.mjs";

const KIT_CONFIG = "ontology.config.json";
const DEFAULT_MD = "docs/ontology.md";

/** @typedef {import("./trace-fact.mjs").FactEvidence} FactEvidence A fact that a term rests on. */
/** @typedef {import("./trace-fact.mjs").EvidenceState} EvidenceState Whether the evidence has changed since it was reviewed. */

/** The causes that a change in the source's own ontology gives a term. Only the record holds them: the source cannot be read here. */
async function sourceCauses({ git, revision, term }) {
  const entry = Object.values((await recordAt(git, revision, "Vocabulary"))?.returnedForReview ?? {}).find(({ name }) => name === term);
  return (entry?.causes ?? []).filter(({ sourceTerm }) => sourceTerm);
}

/** The Markdown and Turtle paths at a revision, from the kit config when it is there. */
async function vocabularyPaths(git, revision) {
  let md = DEFAULT_MD;
  const text = await git.show(revision, KIT_CONFIG);
  if (text !== null) {
    try {
      md = JSON.parse(text).ontologyPath ?? DEFAULT_MD;
    } catch {
      md = DEFAULT_MD;
    }
  }
  return { md, ttl: md.replace(/\.md$/, ".ttl") };
}

/**
 * Traces an accepted term for a reader (B75):
 * - both vocabulary forms at one approved revision;
 * - the term's ReviewDecision;
 * - each supporting exported page or fact at the Export revision, with its source identity;
 * - the evidence limitations;
 * - where the group has a repository export, whether the evidence has changed since it was reviewed (B37). A changed term is not a gap: the published version stands.
 * @param {{git: import("../lib/git.mjs").Git, gh: import("../lib/gh.mjs").Gh, term: string, revision?: string}} input Wrappers, term and revision (default HEAD).
 * @returns {Promise<{term: string, ttl: import("./trace.mjs").ArtefactTrace, md: import("./trace.mjs").ArtefactTrace, sameRevision: boolean, definedInTtl: boolean, listedInMd: boolean, decision: import("../extract/decisions.mjs").VocabularyDecision|null, exportRevision: string|null, evidence: ({path: string, lines?: [number, number], confluencePageId: string, url: string, version: number, lastModifiedAt: string|null}|FactEvidence)[], reuses?: string, evidenceState?: EvidenceState, missingEvidence: string[], limitations: string[]}>} The trace; decision is null when the term has none, and missingEvidence lists cited pages, and facts as "<path>#<fact>", not found at the Export revision. evidenceState is left out where the group has no repository export at the revision. For a ReusedTerm, reuses is the source term's full address; definedInTtl is then true when the reference is there, and listedInMd when its note is.
 * @throws {Error} When either vocabulary form has no history at the revision.
 */
export async function traceTerm({ git, gh, term, revision = "HEAD" }) {
  const resolved = await git.run("rev-parse", revision);
  const paths = await vocabularyPaths(git, resolved);
  const ttl = await traceArtefact({ git, gh, path: paths.ttl, revision: resolved });
  const md = await traceArtefact({ git, gh, path: paths.md, revision: resolved });
  const ttlText = (await git.show(resolved, paths.ttl)) ?? "";
  const mdText = (await git.show(resolved, paths.md)) ?? "";
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const recordText = await git.show(resolved, DECISIONS_FILES.Vocabulary);
  const record = recordText === null ? null : JSON.parse(recordText);
  const decision = record?.decisions?.find((d) => d.term === term) ?? null;
  const exportRevision = record?.exportRevision ?? null;

  const current = await loadExtract(extractAtRevision(git, resolved));
  const evidence = [];
  const missingEvidence = [];
  const basis = decision?.evidenceBasis ?? [];
  const extract = exportRevision && basis.some(({ fact }) => fact) ? await loadExtract(extractAtRevision(git, exportRevision)) : null;
  for (const citation of basis) {
    if (citation.fact) {
      const found = factEvidence(extract, current, citation);
      if (found) evidence.push(found);
      else missingEvidence.push(`${citation.path}#${citation.fact}`);
      continue;
    }
    const text = exportRevision ? await git.show(exportRevision, citation.path) : null;
    if (text === null) {
      missingEvidence.push(citation.path);
      continue;
    }
    const page = describePage(text);
    evidence.push({
      path: citation.path,
      ...(citation.lines ? { lines: citation.lines } : {}),
      confluencePageId: page.confluencePageId,
      url: page.url,
      version: page.version,
      lastModifiedAt: page.lastModifiedAt,
    });
  }

  const reuses = decision?.reuses, state = current && evidenceState({ extract: current, basis, others: await sourceCauses({ git, revision: resolved, term }) });
  return {
    term,
    ...(reuses ? { reuses } : {}),
    ttl,
    md,
    sameRevision: ttl.commit === md.commit,
    definedInTtl: reuses ? ttlText.includes(`:${REUSED_PREFIX}${term} owl:sameAs <${reuses}> `) : new RegExp(`^:${escaped} a `, "m").test(ttlText),
    listedInMd: mdText.includes(reuses ? `**\`${REUSED_PREFIX}${term}\`** — ${reusedTermNote(term, reuses)}` : `| \`${term}\` |`),
    decision,
    exportRevision,
    evidence,
    missingEvidence,
    limitations: decision?.limitations ?? [],
    ...(state ? { evidenceState: state } : {}),
  };
}

/**
 * Whether a term trace is complete for a reader: a decision, both forms in the same approved pull request with an approval on its head, the term in both forms, and every evidence page and fact found.
 * @param {Awaited<ReturnType<typeof traceTerm>>} trace The trace.
 * @returns {string[]} The gaps; empty when the trace is complete.
 */
export function termTraceGaps(trace) {
  const gaps = [];
  if (!trace.decision) gaps.push(`${trace.term} has no ReviewDecision in ${DECISIONS_FILES.Vocabulary}`);
  if (!trace.definedInTtl) gaps.push(`${trace.term} is not ${trace.reuses ? "referred to" : "declared"} in ${trace.ttl.path}`);
  if (!trace.listedInMd) gaps.push(`${trace.term} is not listed in ${trace.md.path}`);
  const ttlPr = trace.ttl.pullRequest?.number ?? null;
  const mdPr = trace.md.pullRequest?.number ?? null;
  if (ttlPr === null || ttlPr !== mdPr) gaps.push(`the two vocabulary forms do not trace to the same merged pull request (#${ttlPr ?? "none"}, #${mdPr ?? "none"})`);
  else if (!trace.ttl.approvalCoversMergedHead) gaps.push(`pull request #${ttlPr} has no approval on its merged head`);
  for (const path of trace.missingEvidence) gaps.push(`${path} was not found at Export revision ${trace.exportRevision ?? "(none)"}`);
  return gaps;
}
