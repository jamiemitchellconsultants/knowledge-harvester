// The Export phase checks (C9; B2, B4, B5, B73): the manifest reconciles, no item failed, and the exported
// page count matches the space admin's expectedPageCount unless the difference is acknowledged for this revision.
import { countTotals, validateManifest } from "../lib/confluence-manifest.mjs";
import { codeSpan, displayField, markdownText } from "../lib/safe-text.mjs";

/** The pull request body heading that explains a count difference. */
export const COUNT_DIFFERENCE_HEADING = "## Count difference";
/** The label that acknowledges a count difference. */
export const COUNT_ACKNOWLEDGED_LABEL = "count-acknowledged";

/**
 * The export revision under review: the last commit at or before head that changed content/manifest.json (B73).
 * @param {import("../lib/git.mjs").Git} git The wrapper.
 * @param {string} head The pull request head commit.
 * @returns {Promise<string>} The full SHA, or "" when no commit changed it.
 */
export async function exportRevision(git, head) {
  return git.run("log", "-1", "--format=%H", head, "--", "content/manifest.json");
}

/**
 * The text under COUNT_DIFFERENCE_HEADING up to the next "## " heading, with HTML comments removed and trimmed.
 * @param {string|null} body Pull request body.
 * @returns {string} The section text, or "".
 */
export function countDifferenceSection(body) {
  const lines = String(body ?? "").replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) => line.trim() === COUNT_DIFFERENCE_HEADING);
  if (start === -1) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^## /.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n").replace(/<!--[\s\S]*?-->/g, "").trim();
}

/** Whether the section names the revision and says something besides it. */
function explains(section, short) {
  if (!short || !section.toLowerCase().includes(short.toLowerCase())) return false;
  const remainder = section.replace(new RegExp(`${short}[0-9a-f]*`, "gi"), "").replace(/\brevision\b/gi, "");
  return /[a-z]/i.test(remainder);
}

/**
 * Runs the Export phase checks (B2, B4, B5, B73).
 * - The manifest must validate.
 * - Each failed item is a problem, with its title and reason as text that Markdown does not act on.
 * - Each attachment recorded as copied must be among files, when files is given: publishing once left out a file that an ignore rule matched (issue 201).
 * - Exported pages, counted from the items and not read from the totals, must equal expectedPageCount, unless the pull request has COUNT_ACKNOWLEDGED_LABEL and a count-difference section that names the first seven characters of the export revision and explains the difference.
 * expectedPageCount is read from the config that the caller gives. The gate gives the base branch's, because a pull request could set the head's to whatever it exported.
 * @param {{manifest: import("../lib/confluence-manifest.mjs").ExportManifestData, config: import("../lib/group-config.mjs").GroupConfig|null, labels: string[], body: string|null, exportRevision: string, files?: Set<string>|null}} input The head manifest, the config that holds the space admin's count (null when it cannot be read, which counts as no count), the labels, the body, the export revision, and the paths of the files under content/ at the head commit (default null, which skips the attachment check).
 * @returns {{problems: string[], notes: string[]}} The result.
 */
export function checkExport({ manifest, config, labels, body, exportRevision: revision, files = null }) {
  const problems = validateManifest(manifest).map((problem) => `Manifest: ${problem}`);
  const notes = [];
  for (const item of manifest.items ?? []) {
    // The title and the reason come from Confluence, and the gate summary is rendered, so they are written as text on one line.
    if (item.outcome === "failed") problems.push(`Failed item ${markdownText(String(item.id))} ${markdownText(String(item.title))}: ${markdownText(String(item.reason))}`);
    for (const attachment of files ? item.attachments ?? [] : []) {
      if (attachment.outcome !== "copied" || files.has(attachment.path)) continue;
      problems.push(`Attachment ${codeSpan(String(attachment.filename))} of page ${displayField(String(item.id))} is recorded as copied to ${codeSpan(String(attachment.path))}, but the export does not hold that file.`);
    }
  }

  const expected = config?.confluence?.expectedPageCount;
  const exported = countTotals(manifest.items ?? []).pages.exported;
  const short = (revision ?? "").slice(0, 7);
  if (expected === null || expected === undefined) {
    problems.push("expectedPageCount is not set in confluence-import.json on the base branch; the gate needs the space admin's independently established page count, set by a pull request that merges before this one.");
  } else if (exported !== expected) {
    const acknowledged = (labels ?? []).includes(COUNT_ACKNOWLEDGED_LABEL) && explains(countDifferenceSection(body), short);
    if (acknowledged) {
      notes.push(`Count difference acknowledged for export revision ${short}: exported ${exported}, expected ${expected}.`);
    } else {
      problems.push(`Exported pages: ${exported}; expected (expectedPageCount): ${expected}. To accept the difference, add the count-acknowledged label and a "## Count difference" section that names export revision ${short} and explains it.`);
    }
  }
  return { problems, notes };
}
