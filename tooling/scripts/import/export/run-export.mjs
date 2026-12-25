// One complete export run (C5): resolve the selection, fetch and convert every exportable page,
// copy attachments, write the ExportManifest and verify the freeze. It writes only the working tree;
// publishing the result is a later stage.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, sep } from "node:path";
import { mapLimit } from "../lib/concurrency.mjs";
import { canonicalJson } from "../lib/canonical-json.mjs";
import { EXTRACT_FOLDER, clearConfluenceContent } from "../lib/repository-manifest.mjs";
import { createStageReport } from "../lib/stage-report.mjs";
import { markdownText } from "../lib/safe-text.mjs";
import { classifyItem, resolveSelection, SelectionGapError } from "./selection.mjs";
import { convertStorage, findPlaceholders } from "./storage-to-markdown.mjs";
import { blogPostPath, commentsPath, pagePath, renderPage, sourceHash } from "./page-writer.mjs";
import { parseFrontMatter, renderFrontMatter } from "../lib/front-matter.mjs";
import { copyAttachments } from "./attachments.mjs";
import { buildManifest, MANIFEST_PATH, validateManifest } from "./manifest.mjs";
import { verifyFreeze } from "./freeze.mjs";

/** Orders comments by numeric id, or by string when either id is not numeric. */
const byCommentId = (a, b) => {
  const [x, y] = [String(a.id), String(b.id)];
  if (/^\d+$/.test(x) && /^\d+$/.test(y)) return BigInt(x) < BigInt(y) ? -1 : BigInt(x) > BigInt(y) ? 1 : 0;
  return x < y ? -1 : x > y ? 1 : 0;
};
/**
 * Reads every Markdown file under <cwd>/content, apart from the repository extract, before a run replaces them.
 * @param {string} cwd Repository root.
 * @returns {Map<string, string>} Repository path ("content/..." with "/" separators) → file text, exactly as on disk.
 */
function readPreviousMarkdown(cwd) {
  const files = new Map();
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (full !== join(cwd, EXTRACT_FOLDER)) walk(full);
      }
      else if (entry.name.endsWith(".md")) files.set(relative(cwd, full).split(sep).join("/"), readFileSync(full, "utf8"));
    }
  };
  if (existsSync(join(cwd, "content"))) walk(join(cwd, "content"));
  return files;
}

/**
 * Chooses the text to write for a file: the previous run's text, byte for byte, when the file is unchanged apart from
 * exportedAt and line endings, so a re-export that adds a page leaves every earlier page as it was; otherwise the new text.
 * @param {string|undefined} previous The previous text at the same path, or undefined.
 * @param {string} text The text this run produced.
 * @param {(exportedAt: unknown) => string} [renderWith] Renders this run's text with another exportedAt; omitted for a file with no exportedAt.
 * @returns {string} The text to write.
 */
function keepUnchanged(previous, text, renderWith) {
  if (previous === undefined) return text;
  const normalized = previous.replace(/\r\n/g, "\n");
  const candidate = renderWith ? renderWith(parseFrontMatter(normalized).data.exportedAt) : text;
  return candidate === normalized ? previous : text;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** Encodes a path segment so it is a valid Markdown link destination (spaces and brackets included). */
const linkSegment = (segment) => encodeURIComponent(segment).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * Runs one export into <cwd>/content, replacing everything there but the repository extract. A page or comments file whose new text differs
 * from the previous run's only in exportedAt or line endings keeps the previous file byte for byte, so adding a late-found page
 * to the selection changes only that page and the manifest.
 * 1. Resolve the selection, with the config's include options (B9).
 * 2. Take exportedAt once, and read the previous run's Markdown files.
 * 3. Pass one, client.concurrency at a time: classify each item; for each exportable page or blog post fetch it, its ancestors (none for a blog post), its space key, its attachments (copying within the cap) and, when include.comments is set, its footer comments. A fetch or copy failure makes the item failed with its reason.
 * 4. Index the pages that succeeded by id and by space key and title.
 * 5. Pass two: convert and write each successful page, resolving links:
 *    - a page target, or a "<site>/wiki/spaces/<key>/pages/<id>" URL, that is in the index becomes a relative path from the page's folder;
 *    - any other page target becomes "<site>/wiki/display/<spaceKey>/<title>", with the space key and the title encoded, brackets included;
 *    - any other URL is kept unchanged (B15, B59);
 *    - a copied attachment becomes "attachments/<pageId>/<the file name it was copied to>" and any other attachment its Confluence download URL.
 *    When it has footer comments, write them beside it as <path without .md>.comments.md: front matter confluencePageId and commentCount, then one "## Comment <id>" section per comment,
 *    sorted by numeric id (by string when an id is not numeric). The entry gains comments [{id, path}], and their placeholders are listed with a "file" field (B9).
 * 6. Write the manifest and validate it.
 * 7. Verify the freeze over the exported pages; a page that changed, or that cannot be read again, fails the run.
 * @param {{cwd: string, config: import("../lib/group-config.mjs").GroupConfig, client: import("./confluence-client.mjs").ConfluenceClient, now?: () => Date}} options Repository root, config, client and clock.
 * @returns {Promise<{status: "completed"|"failed", manifest: import("./manifest.mjs").ExportManifestData|null, report: import("../lib/stage-report.mjs").StageReport}>} failed on a selection gap, a manifest validation problem, or a page that changed or could not be read again (B6, B46).
 */
export async function runExport({ cwd, config, client, now = () => new Date() }) {
  const { confluence } = config;
  const site = confluence.site.replace(/\/+$/, "");

  // 1. Resolve the selection; a gap writes nothing (B46).
  let selection;
  try {
    selection = await resolveSelection(confluence.selection, client, confluence.include);
  } catch (error) {
    if (!(error instanceof SelectionGapError)) throw error;
    return {
      status: "failed",
      manifest: null,
      report: createStageReport({
        stage: "Export",
        outcome: "failed",
        summary: "The selection could not be fully resolved, so nothing will be published.",
        affected: error.gaps.map((gap) => `${gap.rule}: ${gap.reason}`),
        nextAction: "Check the space key, root page ID or query and the service account's access, then dispatch the export again",
        role: "owner team",
      }),
    };
  }

  // 2. One timestamp for the whole run.
  const exportedAt = now().toISOString();
  const previous = readPreviousMarkdown(cwd);
  clearConfluenceContent(cwd);

  // 3. Pass one: classify, fetch and copy attachments.
  const spaceKeys = new Map();
  const spaceKeyOf = (spaceId) => {
    if (!spaceKeys.has(spaceId)) spaceKeys.set(spaceId, client.getSpaceById(spaceId).then((space) => space.key));
    return spaceKeys.get(spaceId);
  };

  const fetched = await mapLimit(selection.items, client.concurrency, async (item) => {
    const base = { id: item.id, type: item.type, title: item.title, space: null };
    const decision = classifyItem(item);
    if (decision.outcome) return { entry: { ...base, outcome: decision.outcome, reason: decision.reason } };
    try {
      const isBlogPost = item.type === "blogpost";
      const page = isBlogPost ? await client.getBlogPost(item.id) : await client.getPage(item.id);
      const spaceKey = await spaceKeyOf(String(page.spaceId));
      const ancestors = isBlogPost ? [] : await client.listAncestors(item.id);
      const attachmentList = await client.listAttachments(item.id, item.type);
      const comments = confluence.include.comments ? await client.listFooterComments(item.id, item.type) : [];
      const title = page.title ?? item.title;
      const copied = await copyAttachments({
        cwd, site, spaceKey, pageId: item.id, attachments: attachmentList, maxBytes: confluence.maxAttachmentBytes, client,
      });
      const entry = { ...base, title, space: spaceKey, attachments: copied.entries };
      if (copied.failedReason) return { entry: { ...entry, outcome: "failed", reason: copied.failedReason } };
      return { entry, page: { id: item.id, type: item.type, title, spaceKey, page, ancestors, attachments: copied.entries, comments } };
    } catch (error) {
      return { entry: { ...base, outcome: "failed", reason: error.message } };
    }
  });

  // 4. Index the pages that were fetched.
  const ready = fetched.filter((result) => result.page);
  const byId = new Map();
  const byTitle = new Map();
  for (const { page } of ready) {
    page.path = page.type === "blogpost" ? blogPostPath(page.spaceKey, page.id, page.title) : pagePath(page.spaceKey, page.id, page.title);
    byId.set(page.id, page);
    byTitle.set(`${page.spaceKey}\u0000${page.title}`, page);
  }

  // 5. Pass two: convert and write each page.
  const pageUrl = new RegExp(`^${site.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/wiki/spaces/([^/]+)/pages/(\\d+)(?:[/?#].*)?$`);
  for (const result of ready) {
    const { page } = result;
    const relativeTo = (target) => posix.relative(posix.dirname(page.path), target.path);
    const resolvers = {
      resolveLink(target) {
        if (target.kind === "page") {
          const spaceKey = target.spaceKey ?? page.spaceKey;
          const found = byTitle.get(`${spaceKey}\u0000${target.title}`);
          return found ? relativeTo(found) : `${site}/wiki/display/${linkSegment(spaceKey)}/${linkSegment(target.title)}`;
        }
        const match = pageUrl.exec(target.href);
        const found = match ? byId.get(match[2]) : null;
        return found ? relativeTo(found) : target.href;
      },
      resolveAttachment(filename) {
        const attachment = page.attachments.find((a) => a.filename === filename);
        if (attachment?.outcome === "copied") return `attachments/${page.id}/${linkSegment(posix.basename(attachment.path))}`;
        if (attachment?.url) return attachment.url;
        return `${site}/wiki/download/attachments/${page.id}/${linkSegment(filename)}`;
      },
    };
    try {
      const storage = page.page.body?.storage?.value ?? "";
      const { markdown } = convertStorage(storage, resolvers);
      const frontMatter = {
        confluencePageId: page.id,
        title: page.title,
        space: page.spaceKey,
        version: page.page.version?.number,
        // A blog post's address includes its date, so it is taken from Confluence's own link (B9).
        url: page.type === "blogpost" && page.page._links?.webui ? `${site}/wiki${page.page._links.webui}` : `${site}/wiki/spaces/${page.spaceKey}/pages/${page.id}`,
        ancestors: page.ancestors,
        lastModifiedAt: page.page.version?.createdAt ?? null,
        sourceHash: sourceHash(storage),
      };
      const text = renderPage({ ...frontMatter, exportedAt }, markdown);
      mkdirSync(dirname(join(cwd, page.path)), { recursive: true });
      writeFileSync(join(cwd, page.path), keepUnchanged(previous.get(page.path), text, (earlier) => renderPage({ ...frontMatter, exportedAt: earlier }, markdown)));
      const placeholders = findPlaceholders(text);
      let comments;
      if (page.comments.length) {
        const path = commentsPath(page.path);
        const sorted = [...page.comments].sort(byCommentId);
        const sections = sorted.map((c) => `## Comment ${c.id}\n\n${convertStorage(c.body?.storage?.value ?? "", resolvers).markdown.trim()}`);
        const commentsText = `${renderFrontMatter([["confluencePageId", page.id], ["commentCount", sorted.length]])}\n${sections.join("\n\n")}\n`;
        writeFileSync(join(cwd, path), keepUnchanged(previous.get(path), commentsText));
        comments = sorted.map((c) => ({ id: String(c.id), path }));
        placeholders.push(...findPlaceholders(commentsText).map((p) => ({ ...p, file: path })));
      }
      Object.assign(result.entry, {
        outcome: "exported", path: page.path, version: page.page.version?.number, placeholders, ...(comments ? { comments } : {}),
      });
    } catch (error) {
      Object.assign(result.entry, { outcome: "failed", reason: `conversion failed: ${error.message}` });
    }
  }

  // 6. Write and validate the manifest.
  const manifest = buildManifest({ rules: selection.rules, entries: fetched.map((result) => result.entry), exportedAt });
  mkdirSync(dirname(join(cwd, MANIFEST_PATH)), { recursive: true });
  writeFileSync(join(cwd, MANIFEST_PATH), canonicalJson(manifest));
  const problems = validateManifest(manifest);
  if (problems.length) {
    return {
      status: "failed",
      manifest,
      report: createStageReport({
        stage: "Export",
        outcome: "failed",
        summary: "The export manifest does not reconcile, so nothing will be published.",
        outputs: [MANIFEST_PATH],
        affected: problems,
        nextAction: "Report the manifest problems to the tooling maintainers with this run's log",
        role: "operator",
      }),
    };
  }

  // 7. Verify the freeze (B6).
  const exported = manifest.items.filter((item) => item.outcome === "exported");
  // The titles go into the stage report, which GitHub renders, so they are passed as text that Markdown does not act on.
  const changed = await verifyFreeze(client, exported.map((item) => ({ id: item.id, title: markdownText(item.title), version: item.version, type: item.type })));
  if (changed.length) {
    const unread = changed.filter((c) => c.unreadable), moved = changed.filter((c) => !c.unreadable);
    const what = [
      ...(moved.length ? [`${plural(moved.length, "page")} changed during the export`] : []),
      ...(unread.length ? [`${plural(unread.length, "page")} could not be read again`] : []),
    ].join(" and ");
    return {
      status: "failed",
      manifest,
      report: createStageReport({
        stage: "Export",
        outcome: "failed",
        summary: `${what}, so ${unread.length ? "the freeze was not verified" : "the pages were not frozen"}; nothing will be published.`,
        outputs: [MANIFEST_PATH],
        affected: changed.map((c) => (c.unreadable ? `${c.id} ${c.title}: could not be read again: ${c.unreadable}` : `${c.id} ${c.title}: version ${c.exportedVersion} → ${c.currentVersion}`)),
        nextAction: unread.length
          ? "Check that the pages named still exist and that the service account can read them, ask the space admins to stop edits to the selected pages, then dispatch the export again"
          : "Ask the space admins to stop edits to the selected pages, then dispatch the export again",
        role: "owner team",
      }),
    };
  }

  const { totals } = manifest;
  const failedItems = manifest.items.filter((item) => item.outcome === "failed");
  return {
    status: "completed",
    manifest,
    report: createStageReport({
      stage: "Export",
      outcome: "succeeded",
      summary: `Exported ${totals.exported} of ${totals.selected} selected items (${totals.failed} failed, ${totals.excluded} excluded, ${totals.unsupported} unsupported).`,
      outputs: [MANIFEST_PATH],
      affected: failedItems.map((item) => `${item.id} ${markdownText(String(item.title))}: ${markdownText(String(item.reason))}`),
      nextAction: failedItems.length
        ? "Fix the failed items and dispatch the export again"
        : "Publish the result to import/export (the workflow does this) and open the Export pull request",
      role: "owner team",
    }),
  };
}
