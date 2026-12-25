// Copies a page's attachments up to the size cap and records the rest as links back (C5; B14, B58).
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { attachmentPath } from "./page-writer.mjs";

/**
 * @typedef {object} AttachmentEntry
 * @property {string} filename Original file name.
 * @property {number} bytes Size reported by Confluence.
 * @property {"copied"|"attachment-skipped"|"failed"} outcome What happened (B14, B58).
 * @property {string} [path] Repository path, for copied.
 * @property {string} [url] Confluence download URL, for attachment-skipped.
 * @property {string} [reason] Why, for attachment-skipped and failed.
 */

const byTitle = (a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0);

/**
 * Splits a page's attachments into those to copy (fileSize ≤ maxBytes) and those to skip.
 * @param {{title: string, fileSize: number, downloadLink: string}[]} attachments From the client.
 * @param {number} maxBytes The cap.
 * @returns {{copy: object[], skip: object[]}} Both sorted by title.
 */
export function planAttachments(attachments, maxBytes) {
  const sorted = [...attachments].sort(byTitle);
  return {
    copy: sorted.filter((a) => Number(a.fileSize) <= maxBytes),
    skip: sorted.filter((a) => Number(a.fileSize) > maxBytes),
  };
}

/**
 * Copies a page's attachments within the cap and records the rest. Two attachments whose safe names are the same, whatever the case, get separate files.
 * If any copy fails, the page's attachment folder is removed and failedReason is set (B58).
 * @param {{cwd: string, site: string, spaceKey: string, pageId: string, attachments: object[], maxBytes: number, client: import("./confluence-client.mjs").ConfluenceClient}} options Repository root, Confluence site, page and client.
 * @returns {Promise<{entries: AttachmentEntry[], failedReason: string|null}>} Entries sorted by filename. failedReason is "attachment <filename> could not be copied: <error>" for the first failure, or null.
 */
export async function copyAttachments({ cwd, site, spaceKey, pageId, attachments, maxBytes, client }) {
  const { copy, skip } = planAttachments(attachments, maxBytes);
  const entries = skip.map((a) => ({
    filename: a.title, bytes: Number(a.fileSize), outcome: "attachment-skipped",
    url: `${site.replace(/\/+$/, "")}/wiki${a.downloadLink}`,
    reason: `larger than maxAttachmentBytes (${Number(a.fileSize)} > ${maxBytes})`,
  }));

  let failedReason = null;
  let failedName = null;
  const copied = [];
  const taken = new Set();
  for (const a of copy) {
    const entry = { filename: a.title, bytes: Number(a.fileSize) };
    if (failedReason) {
      copied.push({ ...entry, outcome: "failed", reason: `not copied because attachment ${failedName} could not be copied` });
      continue;
    }
    const path = attachmentPath(spaceKey, pageId, a.title, taken);
    try {
      const bytes = await client.download(a.downloadLink);
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), bytes);
      copied.push({ ...entry, outcome: "copied", path });
    } catch (error) {
      failedName = a.title;
      failedReason = `attachment ${a.title} could not be copied: ${error.message}`;
      copied.push({ ...entry, outcome: "failed", reason: failedReason });
    }
  }

  if (failedReason) {
    rmSync(join(cwd, "content", spaceKey, "attachments", pageId), { recursive: true, force: true });
    for (const entry of copied) {
      if (entry.outcome !== "copied") continue;
      entry.outcome = "failed";
      entry.reason = `removed because attachment ${failedName} could not be copied`;
      delete entry.path;
    }
  }

  const all = [...entries, ...copied].sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));
  return { entries: all, failedReason };
}
