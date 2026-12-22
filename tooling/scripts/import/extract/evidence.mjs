// The approved evidence a Vocabulary session works from (C7, B8): the pages of a Confluence export, the facts of a
// repository export, or both.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MANIFEST_PATH, parseManifest } from "../lib/confluence-manifest.mjs";
import { extractInFolder, loadExtract } from "../lib/extract-store.mjs";
import { extractPageGaps } from "../lib/fact-evidence.mjs";
import { pageGaps } from "./batches.mjs";
import { isDivisionDerived } from "../lib/group-config.mjs";
import { REPOSITORY_MANIFEST_PATH } from "../lib/repository-manifest.mjs";

/** @typedef {import("../lib/extract-store.mjs").ExtractData} ExtractData Everything in content/_repository/ at one revision. */
/** @typedef {{manifest: import("../lib/confluence-manifest.mjs").ExportManifestData, extract: ExtractData|null, gaps: Map<string, object>}} Evidence Everything an extraction session works from. manifest has no items when there is no Confluence export. */

/** The group config file, read here without the config loader so that a broken file is reported where the command loads it. */
const CONFIG_FILE = "confluence-import.json";

/**
 * Loads a checkout's approved evidence from both manifests.
 * @param {string} cwd The group checkout.
 * @param {{skipExtract?: boolean}} [options] skipExtract leaves content/_repository/ unread, for a division-derived group (B40, ADR 0019); default false.
 * @returns {Promise<Evidence>} The evidence; gaps joins pageGaps and extractPageGaps. With skipExtract, extract is null, and a missing Confluence manifest gives a manifest with no items.
 * @throws {Error} When a manifest or page does not parse, or, without skipExtract, there is no export at all.
 */
export async function loadEvidence(cwd, { skipExtract = false } = {}) {
  const extract = skipExtract ? null : await loadExtract(extractInFolder(cwd));
  const file = join(cwd, MANIFEST_PATH);
  // With neither export, reading the missing manifest fails and names it. A division-derived group may have no other export at all (B52).
  const noConfluence = !existsSync(file) && (extract || skipExtract);
  const manifest = noConfluence ? { items: [] } : parseManifest(readFileSync(file, "utf8"));
  return { manifest, extract, gaps: new Map([...pageGaps(manifest), ...extractPageGaps(extract)]) };
}

/**
 * Whether the Vocabulary and Graph helpers read content/_repository/ in this checkout: its manifest is there and the group config is not division-derived (B40).
 * @param {string} cwd The group checkout.
 * @returns {boolean} True when they read it. A group config that cannot be read counts as not division-derived: the command reports it when it loads the config.
 */
export function readsExtract(cwd) {
  if (!existsSync(join(cwd, REPOSITORY_MANIFEST_PATH))) return false;
  try {
    return !isDivisionDerived(JSON.parse(readFileSync(join(cwd, CONFIG_FILE), "utf8")));
  } catch {
    return true;
  }
}

/** What Vocabulary and Graph say in a division group with no other export (B52). */
export const NO_OTHER_EVIDENCE = "This group's only export is its division evidence, which Vocabulary and Graph never use (ADR 0019), so there is nothing to work from until a Confluence export is added.";

/**
 * The note for a division group that has no Confluence export in the checkout (B52).
 * @param {string} cwd The group checkout.
 * @param {{exportSource?: string}} config The group config.
 * @returns {string|null} NO_OTHER_EVIDENCE, or null.
 */
export function otherEvidenceNote(cwd, config) {
  return isDivisionDerived(config) && !existsSync(join(cwd, MANIFEST_PATH)) ? NO_OTHER_EVIDENCE : null;
}
