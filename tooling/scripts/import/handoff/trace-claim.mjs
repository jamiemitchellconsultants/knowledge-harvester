// The Graph reader handoff (C10, B86): a published claim traced to the graph source and its generated view at one
// approved revision, to its ReviewDecision and the list it was checked against, and to its cited exported lines.
import { DECISIONS_FILES } from "../lib/decision-files.mjs";
import { CLAIMS_FILE } from "../lib/graph-kit.mjs";
import { REPOSITORY_MANIFEST_PATH } from "../lib/repository-manifest.mjs";
import { extractAtRevision, loadExtract } from "../lib/extract-store.mjs";
import { evidenceState, factEvidence } from "./trace-fact.mjs";
import { describePage, traceArtefact } from "./trace.mjs";

const KIT_CONFIG = "ontology.config.json";
const DEFAULT_ROOT = "docs/source-knowledge-graph";

/** The graph root at a revision, from the kit config when it is there. */
async function graphRoot(git, revision) {
  const text = await git.show(revision, KIT_CONFIG);
  if (text === null) return DEFAULT_ROOT;
  try {
    return JSON.parse(text).sourceGraph?.root ?? DEFAULT_ROOT;
  } catch {
    return DEFAULT_ROOT;
  }
}

/**
 * The revision whose graph files the claims were approved with. A repository export keeps the graph's records in step (ADR 0014), so its pull request is often the last to change them, but it approves no claim: only a Graph pull request changes the decisions.
 */
async function claimsRevision(git, resolved) {
  if ((await git.show(resolved, REPOSITORY_MANIFEST_PATH)) === null) return resolved;
  // The merge, and not a commit of the branch, has the generated view as well as the source.
  return (await git.run("log", "-1", "--first-parent", "--format=%H", resolved, "--", DECISIONS_FILES.Graph)) || resolved;
}

/**
 * Traces a published claim (B86): the graph source and its generated view at one approved revision; the claim's decision; and each cited range's exported lines at the Export revision, with the page's source identity.
 * - source traces <root>/import-claims.ttl, where root is sourceGraph.root in ontology.config.json at the revision (default "docs/source-knowledge-graph").
 * - In a group with a repository export, source and view are traced from the revision that published the decisions, because an export updates the graph's records but approves no claim (B66).
 * - view traces the most recently changed file under the root that is not a .ttl file.
 * - A citation of a fact leads on to the lines of the source repository that state it (B23). It has the fact's id, statement, the repository, the commit it was reviewed at and its sources, each with path, commit, lines and evidenceKind, instead of the page's text and Confluence fields.
 * - evidenceState says whether the evidence has changed since it was reviewed (B37). It is there only in a group with a repository export.
 * - masterList is the masterList field of import/decisions/graph.json at the revision, or null when that field is absent.
 * @param {{git: import("../lib/git.mjs").Git, gh: import("../lib/gh.mjs").Gh, claimId: string, revision?: string}} input Context; revision defaults to HEAD.
 * @returns {Promise<{claim: string, source: import("./trace.mjs").ArtefactTrace, view: import("./trace.mjs").ArtefactTrace|null, sameRevision: boolean, decision: object|null, masterList: {division: string, path: string, commit: string}|null, citations: ({path: string, startLine: number, endLine: number, lines: string[], confluencePageId: string, url: string, version: number}|Omit<import("./trace-fact.mjs").FactEvidence, "lines"> & {startLine: number, endLine: number})[], missingEvidence?: string[], evidenceState?: import("./trace-fact.mjs").EvidenceState}>} The trace. view is null and sameRevision false when the root holds no view; decision is null when the record has no entry for the claim. missingEvidence is there only when a cited fact is not at the Export revision, as "<path>#<fact>".
 * @throws {Error} "import/decisions/graph.json is missing at <revision>" when the record is absent; traceArtefact's error when the claims file has no history.
 */
export async function traceClaim({ git, gh, claimId, revision = "HEAD" }) {
  const resolved = await git.run("rev-parse", revision);
  const recordText = await git.show(resolved, DECISIONS_FILES.Graph);
  if (recordText === null) throw new Error(`${DECISIONS_FILES.Graph} is missing at ${revision}`);
  const record = JSON.parse(recordText);
  const approved = await claimsRevision(git, resolved);
  const root = await graphRoot(git, approved);

  const source = await traceArtefact({ git, gh, path: `${root}/${CLAIMS_FILE}`, revision: approved });
  const candidates = (await git.run("ls-tree", "-r", "--name-only", approved, "--", root)).split("\n").filter((path) => path && !path.endsWith(".ttl")).sort();
  let viewPath = null;
  let latest = -Infinity;
  for (const path of candidates) {
    const time = Number(await git.run("log", "-1", "--format=%ct", approved, "--", path));
    if (time > latest) {
      latest = time;
      viewPath = path;
    }
  }
  const view = viewPath === null ? null : await traceArtefact({ git, gh, path: viewPath, revision: approved });

  const decision = (record.decisions ?? []).find((entry) => entry.claim === claimId) ?? null;
  const basis = decision?.evidenceBasis ?? [], current = await loadExtract(extractAtRevision(git, resolved));
  const extract = basis.some(({ fact }) => fact) ? await loadExtract(extractAtRevision(git, record.exportRevision)) : null;
  const citations = [], missingEvidence = [];
  for (const entry of basis) {
    if (entry.fact) {
      const found = factEvidence(extract, current, entry);
      if (!found) missingEvidence.push(`${entry.path}#${entry.fact}`);
      else {
        const { lines: [startLine, endLine], ...fact } = found;
        citations.push({ ...fact, startLine, endLine });
      }
      continue;
    }
    const text = record.exportRevision ? await git.show(record.exportRevision, entry.path) : null;
    if (text === null) continue;
    const page = describePage(text);
    citations.push({
      path: entry.path, startLine: entry.startLine, endLine: entry.endLine,
      lines: text.split("\n").slice(entry.startLine - 1, entry.endLine),
      confluencePageId: page.confluencePageId, url: page.url, version: page.version,
    });
  }
  return {
    claim: claimId,
    source,
    view,
    sameRevision: view !== null && source.commit === view.commit,
    decision,
    masterList: record.masterList ?? null,
    citations,
    ...(missingEvidence.length ? { missingEvidence } : {}),
    ...(current ? { evidenceState: evidenceState({ extract: current, basis }) } : {}),
  };
}
