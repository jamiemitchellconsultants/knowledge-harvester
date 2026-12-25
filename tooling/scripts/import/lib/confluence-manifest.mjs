// The ExportManifest (C5): one entry per selected item with its ManifestOutcome, and totals that
// reconcile (B2). Serialised with canonicalJson so two runs differ only in exportedAt (Q6, B16).

/** The ExportManifest path. */
export const MANIFEST_PATH = "content/manifest.json";
/** The item-level ManifestOutcome values; attachment-skipped is attachment-level. */
export const ITEM_OUTCOMES = ["exported", "failed", "excluded", "unsupported"];

const NEEDS_REASON = ["failed", "excluded", "unsupported"];

/**
 * @typedef {object} ManifestEntry
 * @property {string} id Content id.
 * @property {string} type Content type.
 * @property {string} title Title.
 * @property {string|null} space Space key, when known.
 * @property {"exported"|"failed"|"excluded"|"unsupported"} outcome The item's ManifestOutcome.
 * @property {string} [reason] Required for failed, excluded and unsupported.
 * @property {string} [path] The page file, for exported.
 * @property {number} [version] The exported version, for exported.
 * @property {{macro: string, line: number, file?: string}[]} placeholders The page's UnconvertedPlaceholder lines; file names the comments file for a placeholder in a comment (B9).
 * @property {{id: string, path: string}[]} [comments] The footer comments exported beside the page or blog post (B9).
 * @property {{filename: string, bytes: number, outcome: "copied"|"attachment-skipped"|"failed", path?: string, url?: string, reason?: string}[]} attachments The page's attachments.
 */

/**
 * @typedef {object} ExportManifestData
 * @property {1} schemaVersion Format version.
 * @property {string} exportedAt The run's timestamp.
 * @property {{rules: string[], itemCount: number}} selection The selection as resolved.
 * @property {{selected: number, exported: number, failed: number, excluded: number, unsupported: number, pages: {selected: number, exported: number}, blogPosts: {selected: number, exported: number}, comments: number, attachmentsCopied: number, attachmentsSkipped: number, placeholders: number}} totals Totals (B2).
 * @property {ManifestEntry[]} items One entry per selected item, sorted by numeric id.
 */

const byNumericId = (a, b) => {
  const x = BigInt(a.id);
  const y = BigInt(b.id);
  return x < y ? -1 : x > y ? 1 : 0;
};

/** Copies an entry without undefined values, so it round-trips through JSON unchanged. */
function copyEntry(entry) {
  const copy = {};
  for (const [key, value] of Object.entries(entry)) if (value !== undefined) copy[key] = structuredClone(value);
  copy.placeholders ??= [];
  copy.attachments ??= [];
  return copy;
}

/**
 * Counts the totals from the entries themselves (B2). An entry without a placeholders, attachments or comments list counts as having none.
 * @param {ManifestEntry[]} items The manifest's entries.
 * @returns {ExportManifestData["totals"]} The totals.
 */
export function countTotals(items) {
  const count = (predicate) => items.filter(predicate).length;
  const attachments = items.flatMap((item) => item.attachments ?? []);
  return {
    selected: items.length,
    exported: count((i) => i.outcome === "exported"),
    failed: count((i) => i.outcome === "failed"),
    excluded: count((i) => i.outcome === "excluded"),
    unsupported: count((i) => i.outcome === "unsupported"),
    pages: { selected: count((i) => i.type === "page"), exported: count((i) => i.type === "page" && i.outcome === "exported") },
    blogPosts: { selected: count((i) => i.type === "blogpost"), exported: count((i) => i.type === "blogpost" && i.outcome === "exported") },
    comments: items.reduce((sum, i) => sum + (i.comments?.length ?? 0), 0),
    attachmentsCopied: attachments.filter((a) => a.outcome === "copied").length,
    attachmentsSkipped: attachments.filter((a) => a.outcome === "attachment-skipped").length,
    placeholders: items.reduce((sum, i) => sum + (i.placeholders?.length ?? 0), 0),
  };
}

/**
 * Builds the manifest. Entries with no placeholders or attachments get empty arrays.
 * @param {{rules: string[], entries: ManifestEntry[], exportedAt: string}} input The resolved rules, one entry per selected item, and the timestamp.
 * @returns {ExportManifestData} The manifest.
 */
export function buildManifest({ rules, entries, exportedAt }) {
  const items = entries.map(copyEntry).sort(byNumericId);
  return { schemaVersion: 1, exportedAt, selection: { rules: [...rules], itemCount: items.length }, totals: countTotals(items), items };
}

/**
 * Checks the manifest's accounting (B2):
 * - every entry has one known outcome;
 * - failed, excluded and unsupported entries carry a reason;
 * - exported entries have a path;
 * - ids are unique;
 * - the outcome totals add up to selected, and selected equals selection.itemCount;
 * - every total is the number that countTotals gives for the entries, so that no check rests on a number the manifest only declares.
 * @param {ExportManifestData} manifest The manifest.
 * @returns {string[]} Problems; empty when valid.
 */
export function validateManifest(manifest) {
  const problems = [];
  const seen = new Set();
  for (const item of manifest.items ?? []) {
    if (!ITEM_OUTCOMES.includes(item.outcome)) problems.push(`item ${item.id} has unknown outcome ${item.outcome}`);
    if (NEEDS_REASON.includes(item.outcome) && !item.reason) problems.push(`item ${item.id} is ${item.outcome} but has no reason`);
    if (item.outcome === "exported" && !item.path) problems.push(`item ${item.id} is exported but has no path`);
    if (seen.has(item.id)) problems.push(`item ${item.id} appears more than once`);
    seen.add(item.id);
  }
  const t = manifest.totals ?? {};
  const sum = (t.exported ?? 0) + (t.failed ?? 0) + (t.excluded ?? 0) + (t.unsupported ?? 0);
  if (sum !== t.selected) problems.push(`outcome totals add up to ${sum}, not selected ${t.selected}`);
  if (t.selected !== manifest.selection?.itemCount) problems.push(`selected ${t.selected} does not equal the selection's itemCount ${manifest.selection?.itemCount}`);
  if (t.selected !== (manifest.items ?? []).length) problems.push(`selected ${t.selected} does not equal the ${(manifest.items ?? []).length} items listed`);
  const declared = (value) => (value === undefined ? "missing" : JSON.stringify(value));
  for (const [key, counted] of Object.entries(countTotals(manifest.items ?? []))) {
    // The three checks above already name a wrong selected.
    if (key === "selected") continue;
    for (const [name, given, real] of typeof counted === "object" ? Object.keys(counted).map((part) => [`${key}.${part}`, t[key]?.[part], counted[part]]) : [[key, t[key], counted]]) {
      if (given !== real) problems.push(`totals.${name} is ${declared(given)}, but the items give ${real}`);
    }
  }
  return problems;
}

/**
 * Parses manifest text.
 * @param {string} text File contents.
 * @returns {ExportManifestData} The manifest.
 * @throws {SyntaxError} When the text is not JSON.
 */
export function parseManifest(text) {
  return JSON.parse(text);
}
