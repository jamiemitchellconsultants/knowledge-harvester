// The Export pull request body and the link that opens it (B47, B74). The export run prepares both, so the
// owner team opens the pull request with the sub-issue, export revision and fingerprint already filled in.
import { fingerprintLine } from "./fingerprint.mjs";

/** Where bootstrap installs the Export pull request template in a group repository. */
export const EXPORT_TEMPLATE_PATH = ".github/PULL_REQUEST_TEMPLATE/export.md";

/**
 * Fills the Export template.
 * @param {{template: string, exportIssue: number|null, revision: string, fingerprint: string, closes?: boolean}} input The template text, the Export sub-issue (null keeps its placeholder), the export revision, the fingerprint, and whether the pull request closes the sub-issue (default true); false removes the template's Closes line (B6).
 * @returns {string} The body, ending with exactly one "AI-Fingerprint: sha256:<fingerprint>" line.
 */
export function exportPrBody({ template, exportIssue, revision, fingerprint, closes = true }) {
  let body = template.replace(/Export revision: <[^>]*>/, `Export revision: ${revision.slice(0, 7)}`);
  if (!closes) body = body.replace(/^Closes #.*\n/m, "");
  else if (exportIssue !== null && exportIssue !== undefined) body = body.replace("<the Export sub-issue number>", String(exportIssue));
  body = body.replace(/^AI-Fingerprint: .*$\n?/gm, "").replace(/\s*$/, "");
  return `${body}\n\n${fingerprintLine(fingerprint)}\n`;
}

/**
 * The link to GitHub's new pull request form from import/export, with the title and body filled in.
 * @param {{serverUrl: string, repo: string, defaultBranch: string, title: string, body: string}} input Server, "owner/name", base branch, title and body.
 * @returns {string} The URL.
 */
export function openExportPrUrl({ serverUrl, repo, defaultBranch, title, body }) {
  const query = new URLSearchParams({ quick_pull: "1", title, body });
  return `${serverUrl}/${repo}/compare/${defaultBranch}...import/export?${query}`;
}
