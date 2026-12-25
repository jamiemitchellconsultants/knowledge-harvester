// What reviewers need in an Export pull request (C9): the totals, placeholders, skipped attachments and
// items not exported (B17), and for a replacement, what changed since the previous revision (B50).
import { parseFrontMatter } from "../lib/front-matter.mjs";
import { codeSpan, markdownText } from "../lib/safe-text.mjs";

const list = (lines) => (lines.length ? lines.join("\n") : "None.");
/** A value from the manifest or from a page, as text that Markdown does not act on. */
const text = (value) => markdownText(String(value ?? ""));
/** A web address as a Markdown autolink, or as a code span when it is not an http or https address. */
const address = (url) => {
  const encoded = String(url ?? "").replace(/[\s<>]/g, (c) => encodeURIComponent(c));
  return /^https?:\/\/\S+$/.test(encoded) ? `<${encoded}>` : codeSpan(String(url ?? ""));
};
/** A repository path as the path part of a link, with each segment encoded, brackets included. */
const linkPath = (path) => path.split("/").map((segment) => encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join("/");

/**
 * Titles, macro names, file names and reasons come from Confluence, so they are written as text or as code spans, never as Markdown.
 * Renders what reviewers need to check in an Export pull request (B17): outcome totals (with blog posts and comments when there are any, B9), every placeholder with its page or comments file, every skipped attachment with its page, and every failed, excluded or unsupported item.
 * @param {import("../export/manifest.mjs").ExportManifestData} manifest The head manifest.
 * @returns {string} Markdown starting "### Export totals".
 */
export function renderExportSummary(manifest) {
  const { totals, items } = manifest;
  const where = (item) => (item.path ? codeSpan(String(item.path)) : `${text(item.id)} ${text(item.title)}`);
  // A placeholder in a comment carries its comments file (B9).
  const placeholders = items.flatMap((item) => (item.placeholders ?? []).map((p) => `- ${p.file ? codeSpan(String(p.file)) : where(item)} line ${text(p.line)}: ${text(p.macro)}`));
  const extras = totals.blogPosts.selected || totals.comments
    ? ` Blog posts exported: ${totals.blogPosts.exported} of ${totals.blogPosts.selected} selected. Comments exported: ${totals.comments}.` : "";
  const skipped = items.flatMap((item) => (item.attachments ?? [])
    .filter((a) => a.outcome === "attachment-skipped")
    .map((a) => `- ${where(item)}: ${codeSpan(String(a.filename))} (${text(a.bytes)} bytes), kept in Confluence: ${address(a.url)}`));
  const notExported = items.filter((item) => item.outcome !== "exported").map((item) => `- ${text(item.id)} ${text(item.title)}: ${text(item.outcome)}, ${text(item.reason)}`);
  return [
    "### Export totals",
    ["| Outcome | Items |", "| --- | --- |", ...["exported", "failed", "excluded", "unsupported"].map((o) => `| ${o} | ${totals[o]} |`)].join("\n"),
    `Pages exported: ${totals.pages.exported} of ${totals.pages.selected} selected. Attachments copied: ${totals.attachmentsCopied}; kept in Confluence: ${totals.attachmentsSkipped}.${extras}`,
    "### Unconverted placeholders",
    list(placeholders),
    "### Skipped attachments",
    list(skipped),
    "### Not exported",
    list(notExported),
  ].join("\n\n");
}

/**
 * Finds the newest commit in base..head carrying a "Replaces-Export: <sha>" trailer.
 * @param {import("../lib/git.mjs").Git} git The wrapper.
 * @param {string} base The pull request base commit.
 * @param {string} head The pull request head commit.
 * @returns {Promise<{previous: string, replacement: string}|null>} The replaced and replacing revisions, or null.
 */
export async function findReplacement(git, base, head) {
  const log = await git.run("log", "--format=%H%x00%B%x1e", `${base}..${head}`);
  for (const record of log.split("\x1e")) {
    const [sha, message = ""] = record.trim().split("\x00");
    const match = /^Replaces-Export: ([0-9a-f]{40})$/m.exec(message);
    if (sha && match) return { previous: match[1], replacement: sha.trim() };
  }
  return null;
}

/** Splits a Markdown body into keyed section texts. */
function sections(body) {
  const result = new Map();
  const seen = new Map();
  let key = "(unsectioned content)";
  let lines = [];
  const flush = () => {
    const text = lines.join("\n").trim();
    if (key !== "(unsectioned content)" || text) result.set(key, text);
  };
  for (const line of body.replace(/\r\n/g, "\n").split("\n")) {
    const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!heading) {
      lines.push(line);
      continue;
    }
    flush();
    const count = (seen.get(heading[1]) ?? 0) + 1;
    seen.set(heading[1], count);
    key = count === 1 ? heading[1] : `${heading[1]} (${count})`;
    lines = [];
  }
  flush();
  return result;
}

/**
 * The sections whose text differs between two Markdown bodies.
 * Sections are keyed by heading text; text before the first heading is "(unsectioned content)"; a repeated heading gets " (2)" and so on.
 * @param {string} oldBody Previous body.
 * @param {string} newBody Replacement body.
 * @returns {string[]} Changed, added and removed section keys: those in the new body in its order, then those only in the old body.
 */
export function changedSections(oldBody, newBody) {
  const before = sections(oldBody);
  const after = sections(newBody);
  const changed = [...after].filter(([key, text]) => before.get(key) !== text).map(([key]) => key);
  return [...changed, ...[...before.keys()].filter((key) => !after.has(key))];
}

const byPageId = (a, b) => {
  const x = BigInt(/^\d+$/.test(a.id) ? a.id : 0);
  const y = BigInt(/^\d+$/.test(b.id) ? b.id : 0);
  return x < y ? -1 : x > y ? 1 : a.path < b.path ? -1 : 1;
};

/**
 * Renders the change overview between two export revisions (B50). Pages differing only in exportedAt are omitted. Page titles and section headings are written as text, never as Markdown.
 * @param {{git: import("../lib/git.mjs").Git, previous: string, replacement: string, repoUrl: string}} input The wrapper, both revisions and the repository's web URL.
 * @returns {Promise<string>} Markdown starting "### Changes since the previous export revision".
 */
export async function changeOverview({ git, previous, replacement, repoUrl }) {
  const diff = await git.run("diff", "--name-status", previous, replacement, "--", "content/");
  const isPage = (path) => path.endsWith(".md") && !path.includes("/attachments/");
  const added = [];
  const removed = [];
  const modified = [];
  for (const line of diff.split("\n").filter(Boolean)) {
    const [status, ...paths] = line.split("\t");
    if (status.startsWith("R") || status.startsWith("C")) {
      if (status.startsWith("R") && isPage(paths[0])) removed.push(paths[0]);
      if (isPage(paths[1])) added.push(paths[1]);
    } else if (isPage(paths[0])) {
      (status === "A" ? added : status === "D" ? removed : modified).push(paths[0]);
    }
  }

  const describe = async (revision, path) => {
    const { data, body } = parseFrontMatter((await git.show(revision, path)) ?? "");
    return { path, id: String(data.confluencePageId ?? ""), title: data.title ?? path, data, body };
  };
  const label = (page) => `${text(page.title)} (${codeSpan(page.id)})`;

  const addedLines = (await Promise.all(added.map((p) => describe(replacement, p)))).sort(byPageId)
    .map((page) => `- ${label(page)}: [new copy](${repoUrl}/blob/${replacement}/${linkPath(page.path)})`);
  const removedLines = (await Promise.all(removed.map((p) => describe(previous, p)))).sort(byPageId)
    .map((page) => `- ${label(page)}: [last published copy](${repoUrl}/blob/${previous}/${linkPath(page.path)})`);

  const contentChanges = [];
  const metadataChanges = [];
  for (const path of modified) {
    const [before, after] = await Promise.all([describe(previous, path), describe(replacement, path)]);
    const keys = [...new Set([...Object.keys(before.data), ...Object.keys(after.data)])]
      .filter((key) => key !== "exportedAt" && JSON.stringify(before.data[key]) !== JSON.stringify(after.data[key]));
    if (before.body !== after.body) contentChanges.push({ ...after, detail: changedSections(before.body, after.body).map(text).join(", ") });
    else if (keys.length) metadataChanges.push({ ...after, detail: keys.map(text).join(", ") });
  }
  const detailLines = (pages) => pages.sort(byPageId).map((page) => `- ${label(page)}: ${page.detail}`);

  const groups = [
    ["Added", addedLines], ["Removed", removedLines],
    ["Changed content", detailLines(contentChanges)], ["Source metadata only", detailLines(metadataChanges)],
  ].filter(([, lines]) => lines.length);
  const header = [
    "### Changes since the previous export revision",
    `Previous: \`${previous.slice(0, 7)}\` · Replacement: \`${replacement.slice(0, 7)}\` · [Detailed changes](${repoUrl}/compare/${previous}...${replacement})`,
  ].join("\n");
  const bodyParts = groups.length
    ? groups.map(([title, lines]) => `**${title}**\n\n${lines.join("\n")}`)
    : ["No page changes apart from exportedAt."];
  return [header, ...bodyParts].join("\n\n");
}
