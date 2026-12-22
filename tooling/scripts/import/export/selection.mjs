// Selection resolution (B1, B3, B46): the configured spaces, root pages and CQL query become one
// definite, de-duplicated item list, or the run fails naming every rule it could not resolve.

/** Content types the exporter records as unsupported. */
export const UNSUPPORTED_TYPES = ["whiteboard", "database", "embed"];

/** Raised when one or more selection rules could not be fully resolved (B46). */
export class SelectionGapError extends Error {
  /** @param {{rule: string, reason: string}[]} gaps Each unresolved rule label and why. */
  constructor(gaps) {
    super(`The selection could not be fully resolved: ${gaps.map((gap) => `${gap.rule} (${gap.reason})`).join("; ")}`);
    this.name = "SelectionGapError";
    this.gaps = gaps;
  }
}

/**
 * @typedef {object} SelectedItem
 * @property {string} id Content id.
 * @property {string} type "page", "blogpost", "folder", "whiteboard", "database", "embed" or another type Confluence reports.
 * @property {string} status "current", "archived", "draft" or another status.
 * @property {string} title Title.
 * @property {string[]} matchedBy Labels of every rule that matched the item, in rule order.
 */

/**
 * The label of a rule: "space:<key>", "root:<id>" or "cql:<query>".
 * @param {"space"|"root"|"cql"} kind Rule kind.
 * @param {string} value Key, id or query.
 * @returns {string} The label.
 */
export function ruleLabel(kind, value) {
  return `${kind}:${value}`;
}

/**
 * Resolves the configured selection to a definite list (B1, B9). Spaces contribute their pages; each root page contributes itself and all descendants of any type; the CQL query contributes its results. Links between pages are never followed. Items are de-duplicated by id and sorted by numeric id.
 * When include.blogPosts is true, each space rule also contributes its blog posts. When it is false, blog posts are removed from every rule's results, so they are neither exported nor counted.
 * @param {{spaces: string[], rootPageIds: string[], cql: string}} selection The group config's confluence.selection.
 * @param {import("./confluence-client.mjs").ConfluenceClient} client The client.
 * @param {{blogPosts: boolean, comments: boolean}} [include] The group config's confluence.include; defaults to both false.
 * @returns {Promise<{rules: string[], items: SelectedItem[]}>} The rule labels in config order and the items.
 * @throws {SelectionGapError} After trying every rule, when any space is not visible, a root page cannot be read, or a listing or query fails.
 */
export async function resolveSelection(selection, client, include = { blogPosts: false, comments: false }) {
  const rules = [];
  const gaps = [];
  const found = new Map();
  const add = (rule, raw) => {
    const id = String(raw.id);
    const entry = found.get(id) ?? { id, type: raw.type ?? "page", status: raw.status ?? "current", title: raw.title ?? "", matchedBy: [] };
    if (!entry.matchedBy.includes(rule)) entry.matchedBy.push(rule);
    found.set(id, entry);
  };

  for (const key of selection.spaces ?? []) {
    const rule = ruleLabel("space", key);
    rules.push(rule);
    let space;
    try {
      space = await client.getSpaceByKey(key);
    } catch (error) {
      gaps.push({ rule, reason: `space lookup failed: ${error.message}` });
      continue;
    }
    if (!space) {
      gaps.push({ rule, reason: `space ${key} was not found or is not visible to the service account` });
      continue;
    }
    try {
      for (const page of await client.listSpacePages(space.id)) add(rule, { ...page, type: page.type ?? "page" });
      if (include.blogPosts) for (const post of await client.listSpaceBlogPosts(space.id)) add(rule, { ...post, type: "blogpost" });
    } catch (error) {
      gaps.push({ rule, reason: `listing failed: ${error.message}` });
    }
  }

  for (const rootId of selection.rootPageIds ?? []) {
    const rule = ruleLabel("root", rootId);
    rules.push(rule);
    let root;
    try {
      root = await client.getPage(rootId);
    } catch (error) {
      gaps.push({ rule, reason: `root page cannot be read: ${error.message}` });
      continue;
    }
    add(rule, root);
    try {
      for (const descendant of await client.listDescendants(rootId)) add(rule, descendant);
    } catch (error) {
      gaps.push({ rule, reason: `descendants listing failed: ${error.message}` });
    }
  }

  if (selection.cql) {
    const rule = ruleLabel("cql", selection.cql);
    rules.push(rule);
    try {
      for (const result of await client.searchCql(selection.cql)) add(rule, result);
    } catch (error) {
      gaps.push({ rule, reason: `query failed: ${error.message}` });
    }
  }

  if (gaps.length) throw new SelectionGapError(gaps);
  const items = [...found.values()].filter((item) => include.blogPosts || item.type !== "blogpost").sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  return { rules, items };
}

/**
 * Decides whether an item is exported, excluded or unsupported (B3).
 * @param {SelectedItem} item The item.
 * @returns {{outcome: null} | {outcome: "excluded"|"unsupported", reason: string}} outcome null means export it.
 */
export function classifyItem(item) {
  if (item.type === "page" || item.type === "blogpost") {
    if (item.status === "current") return { outcome: null };
    if (item.status === "archived") return { outcome: "excluded", reason: "archived page" };
    if (item.status === "draft") return { outcome: "excluded", reason: "draft" };
    return { outcome: "excluded", reason: `${item.status} content` };
  }
  if (item.type === "folder") return { outcome: "excluded", reason: "folder: a container with no content of its own" };
  return { outcome: "unsupported", reason: `${item.type} content is not supported` };
}
