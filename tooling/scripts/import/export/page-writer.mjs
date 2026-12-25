// Paths, slugs and file contents of exported pages and attachments (C5; B12, B14, B57).
import { sha256 } from "../lib/tooling-manifest.mjs";
import { renderFrontMatter } from "../lib/front-matter.mjs";

/**
 * A file-name slug: NFKD, combining marks removed, lower-cased, runs of characters other than a–z and 0–9 replaced by "-", leading and trailing "-" removed, cut to 60 characters with no trailing "-", and "page" when empty.
 * @param {string} title The page title.
 * @returns {string} The slug.
 */
export function slugify(title) {
  const slug = String(title).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
  return slug || "page";
}

/**
 * The repository path of an exported page (B12).
 * @param {string} spaceKey Space key.
 * @param {string} pageId Page id.
 * @param {string} title Title.
 * @returns {string} "content/<spaceKey>/<pageId>-<slug>.md".
 */
export function pagePath(spaceKey, pageId, title) {
  return `content/${spaceKey}/${pageId}-${slugify(title)}.md`;
}

/**
 * The repository path of an exported blog post (B9): "content/<spaceKey>/blog/<id>-<slug>.md".
 * @param {string} spaceKey Space key.
 * @param {string} postId Blog post id.
 * @param {string} title Title.
 * @returns {string} The path.
 */
export function blogPostPath(spaceKey, postId, title) {
  return `content/${spaceKey}/blog/${postId}-${slugify(title)}.md`;
}

/**
 * The comments file beside an exported page or blog post (B9): the same path with ".comments.md" in place of ".md".
 * @param {string} path The page or blog post path.
 * @returns {string} The comments path.
 */
export function commentsPath(path) {
  return path.replace(/\.md$/, ".comments.md");
}

/**
 * A safe attachment file name, which every checkout can hold, Windows included: "/", "\\", control characters and : ? * " < > | become "_"; leading dots and trailing dots and spaces are removed; a name that Windows reserves for a device, such as CON or aux.txt, gets a leading "_". An empty result becomes "attachment".
 * @param {string} name Original file name.
 * @returns {string} The safe name.
 */
export function safeFilename(name) {
  // eslint-disable-next-line no-control-regex
  const safe = String(name).replace(/[/\\:?*"<>|\u0000-\u001f\u007f]/g, "_").replace(/^\.+/, "").replace(/[. ]+$/, "");
  if (!safe) return "attachment";
  return /^(con|prn|aux|nul|com[0-9]|lpt[0-9]) *(\.|$)/i.test(safe) ? `_${safe}` : safe;
}

/**
 * A file name that no other file of the folder has, compared without regard to case, so that a checkout on a file system that ignores case keeps both files.
 * A name that is taken gets "-2", "-3" and so on before its extension.
 * @param {string} name The safe file name wanted.
 * @param {Set<string>} taken The names already given in the folder, in lower case; the returned name is added to it.
 * @returns {string} The name to use.
 */
export function uniqueFilename(name, taken) {
  const key = (candidate) => candidate.normalize("NFC").toLowerCase();
  const dot = name.lastIndexOf(".");
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  let unique = name;
  for (let n = 2; taken.has(key(unique)); n += 1) unique = `${stem}-${n}${extension}`;
  taken.add(key(unique));
  return unique;
}

/**
 * The repository path of a copied attachment (B14).
 * @param {string} spaceKey Space key.
 * @param {string} pageId Page id.
 * @param {string} filename Original file name.
 * @param {Set<string>} [taken] The names already given to the page's attachments, as uniqueFilename keeps them; when given, the name is made unique among them.
 * @returns {string} "content/<spaceKey>/attachments/<pageId>/<safeFilename>".
 */
export function attachmentPath(spaceKey, pageId, filename, taken) {
  const safe = safeFilename(filename);
  return `content/${spaceKey}/attachments/${pageId}/${taken ? uniqueFilename(safe, taken) : safe}`;
}

/**
 * The source hash of a storage body.
 * @param {string} storage The storage body.
 * @returns {string} "sha256:<hex>".
 */
export function sourceHash(storage) {
  return `sha256:${sha256(storage)}`;
}

/**
 * @typedef {object} PageFrontMatter
 * @property {string} confluencePageId Page id.
 * @property {string} title Title.
 * @property {string} space Space key.
 * @property {number} version Exported version number.
 * @property {string} url Confluence URL of the page.
 * @property {string[]} ancestors Ancestor ids, root first.
 * @property {string|null} lastModifiedAt The exported version's last-modified time, or null when unknown (B57).
 * @property {string} exportedAt The run's timestamp.
 * @property {string} sourceHash sourceHash of the storage body.
 */

/** The front-matter keys of an exported page file, in the order renderPage writes them. */
export const FRONT_MATTER_KEYS = ["confluencePageId", "title", "space", "version", "url", "ancestors", "lastModifiedAt", "exportedAt", "sourceHash"];

/**
 * Renders an exported page file. Keys appear in the order of PageFrontMatter; lastModifiedAt is omitted when null.
 * @param {PageFrontMatter} frontMatter The values.
 * @param {string} body Markdown body.
 * @returns {string} Front matter, a blank line, then the body.
 */
export function renderPage(frontMatter, body) {
  const entries = FRONT_MATTER_KEYS.map((key) => [key, key === "lastModifiedAt" && frontMatter[key] === null ? undefined : frontMatter[key]]);
  return `${renderFrontMatter(entries)}\n${body}`;
}
