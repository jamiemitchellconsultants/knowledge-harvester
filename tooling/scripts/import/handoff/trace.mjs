// The reader handoff (C10, B74, ADR 0004): traces an approved file to the merged phase pull request and
// the approval that covers it, and describes the manifest or page with its source identity and known gaps.
import { parseFrontMatter } from "../lib/front-matter.mjs";
import { findPlaceholders } from "../lib/placeholders.mjs";
import { markedPhase } from "../gate/tracking.mjs";
import { DIVISION_EXPORT_APPROVAL_SCOPE, EXPORT_APPROVAL_SCOPE, GRAPH_APPROVAL_SCOPE, JOIN_APPROVAL_SCOPE, REPOSITORY_EXPORT_APPROVAL_SCOPE, VOCABULARY_APPROVAL_SCOPE } from "../lib/handoff-wording.mjs";

/** The approval-scope wordings of each phase, one of which its pull request must carry: Export has one for each source. */
const SCOPE_WORDING = { Export: [EXPORT_APPROVAL_SCOPE, REPOSITORY_EXPORT_APPROVAL_SCOPE, DIVISION_EXPORT_APPROVAL_SCOPE], Vocabulary: [VOCABULARY_APPROVAL_SCOPE], Graph: [GRAPH_APPROVAL_SCOPE], Join: [JOIN_APPROVAL_SCOPE] };

/**
 * @typedef {object} ArtefactTrace
 * @property {string} path The traced file.
 * @property {string} revision The full SHA the trace started from.
 * @property {string} commit The last commit at or before revision that changed path.
 * @property {{number: number, url: string, title: string, body: string, mergedAt: string, headSha: string}|null} pullRequest The merged pull request that introduced commit, or null.
 * @property {{user: string, commitId: string, submittedAt: string}[]} approvals Approving reviews.
 * @property {boolean} approvalCoversMergedHead True when an approval was given on the pull request's final head (B74: the reviewed result among drafts or replacements).
 * @property {"Export"|"Vocabulary"|"Graph"|"Join"|null} phase The phase marked in the pull request body.
 * @property {boolean} scopeStated True when the body carries the phase's approval-scope wording (EXPORT_APPROVAL_SCOPE, REPOSITORY_EXPORT_APPROVAL_SCOPE or DIVISION_EXPORT_APPROVAL_SCOPE for Export).
 */

/**
 * Traces a file at a revision to its merged phase pull request and approval (B74).
 * @param {{git: import("../lib/git.mjs").Git, gh: import("../lib/gh.mjs").Gh, path: string, revision?: string}} options Wrappers, the path and the revision (default "HEAD").
 * @returns {Promise<ArtefactTrace>} The trace.
 * @throws {Error} "<path> has no history at <revision>" when no commit changed it.
 */
export async function traceArtefact({ git, gh, path, revision = "HEAD" }) {
  const resolved = await git.run("rev-parse", revision);
  const commit = await git.run("log", "-1", "--format=%H", resolved, "--", path);
  if (!commit) throw new Error(`${path} has no history at ${revision}`);

  const pulls = (await gh.api(gh.repoPath(`/commits/${commit}/pulls`))) ?? [];
  const merged = pulls.find((pr) => pr.merged_at);
  const pullRequest = merged
    ? { number: merged.number, url: merged.html_url, title: merged.title, body: merged.body ?? "", mergedAt: merged.merged_at, headSha: merged.head?.sha ?? "" }
    : null;

  let approvals = [];
  if (pullRequest) {
    const reviews = (await gh.api(gh.repoPath(`/pulls/${pullRequest.number}/reviews`), { paginate: true })) ?? [];
    approvals = reviews.filter((review) => review.state === "APPROVED")
      .map((review) => ({ user: review.user?.login ?? "", commitId: review.commit_id, submittedAt: review.submitted_at }));
  }
  const phase = pullRequest ? markedPhase(pullRequest.body) : null;
  const wordings = SCOPE_WORDING[phase] ?? [];
  return {
    path,
    revision: resolved,
    commit,
    pullRequest,
    approvals,
    approvalCoversMergedHead: Boolean(pullRequest) && approvals.some((approval) => approval.commitId === pullRequest.headSha),
    phase,
    scopeStated: wordings.some((wording) => pullRequest.body.includes(wording)),
  };
}

/**
 * Summarises a manifest for a reader: totals, each item's outcome, and the known gaps of each exported page (placeholders and skipped attachments).
 * @param {import("../lib/confluence-manifest.mjs").ExportManifestData} manifest The manifest.
 * @returns {{totals: object, items: {id: string, title: string, outcome: string, reason?: string}[], gaps: {id: string, title: string, path: string, placeholders: string[], skippedAttachments: string[]}[]}} The summary; gaps lists only pages that have any.
 */
export function describeManifest(manifest) {
  const items = (manifest.items ?? []).map((item) => ({ id: item.id, title: item.title, outcome: item.outcome, ...(item.reason ? { reason: item.reason } : {}) }));
  const gaps = (manifest.items ?? [])
    .filter((item) => item.outcome === "exported")
    .map((item) => ({
      id: item.id,
      title: item.title,
      path: item.path,
      placeholders: (item.placeholders ?? []).map((p) => p.macro),
      skippedAttachments: (item.attachments ?? []).filter((a) => a.outcome === "attachment-skipped").map((a) => a.filename),
    }))
    .filter((gap) => gap.placeholders.length || gap.skippedAttachments.length);
  return { totals: manifest.totals, items, gaps };
}

/**
 * The source identity of an exported page (B74, B57).
 * @param {string} text The page file.
 * @returns {{confluencePageId: string, title: string, url: string, version: number, lastModifiedAt: string|null, placeholders: {macro: string, line: number}[]}} The details.
 */
export function describePage(text) {
  const { data } = parseFrontMatter(text);
  return {
    confluencePageId: data.confluencePageId,
    title: data.title,
    url: data.url,
    version: data.version,
    lastModifiedAt: data.lastModifiedAt ?? null,
    placeholders: findPlaceholders(text),
  };
}
