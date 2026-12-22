// The part of an export that returns terms and claims for review (B34, B35, B65, ADR 0014, ADR 0015). It works on the
// records of the default branch, and makes no review decision.
import { vocabularyNames } from "../gate/vocabulary-checks.mjs";
import { byReturnedId, carryEvidence, carrySourceTerms } from "../lib/evidence-carrier.mjs";
import { emptyProgress } from "../lib/extraction-records.mjs";
import { readDescriptions } from "./source-ontology.mjs";

/** @typedef {import("../lib/extract-store.mjs").ExtractData} ExtractData Everything in content/_repository/ at one revision. */
/** @typedef {import("../lib/repository-manifest.mjs").RepositoryManifest} RepositoryManifest The ExportManifest of a repository export. */
/** @typedef {import("../lib/evidence-carrier.mjs").ReturnedItem} ReturnedItem One term that waits for review. */

/** What the source's ontology says in both versions. An earlier one that cannot be read any more is left out. */
async function readBoth({ manifest, previous, reader, parseTurtle }) {
  const versionOf = async (from) => {
    if (!from?.ontology) return new Map();
    const { contentId, encoding } = from.paths.find(({ path }) => path === from.ontology.path);
    return readDescriptions({ reader, contentId, encoding, parseTurtle });
  };
  return { current: await versionOf(manifest), earlier: await versionOf(previous).catch(() => new Map()) };
}

/**
 * Carries the published vocabulary's evidence to a new extract, and returns the terms that it, or the source's own ontology, affects.
 * @param {{record: object|null, extract: ExtractData, previous: RepositoryManifest|null, ttlText: string|null, namespace: string, openReader: () => Promise<import("./source-reader.mjs").SourceReader>, loadParser: () => Promise<Function>}} input The Vocabulary record on the default branch, or null; the new extract; the published manifest, or null; the published vocabulary's Turtle, or null; the group's namespace; and functions that open the source and load the kit's parser, called only when they are needed.
 * @returns {Promise<{record: object|null, changed: boolean, returned: ReturnedItem[], waiting: ReturnedItem[]}>} The record as the export publishes it, whether that differs, the terms returned now, and every term that waits. A clash with a term that no record holds makes a new record.
 */
export async function returnTerms({ record, extract, previous, ttlText, namespace, openReader, loadParser }) {
  const { manifest } = extract;
  const names = manifest.ontology || previous?.ontology ? vocabularyNames({ ttlText, parseTurtle: await loadParser(), namespace }) : { declared: [], reused: [] };
  const carry = (descriptions) => {
    const progress = structuredClone(record ?? emptyProgress("Vocabulary"));
    const results = [carryEvidence({ progress, extract }), carrySourceTerms({ progress, ...names, ontology: manifest.ontology, previous: previous?.ontology ?? null, descriptions })];
    const waiting = Object.values(progress.returnedForReview ?? {}), now = new Set(results.flatMap(({ returned }) => returned));
    return { record: progress, changed: results.some(({ changed }) => changed), returned: waiting.filter(({ id }) => now.has(id)).sort(byReturnedId), waiting: waiting.sort(byReturnedId) };
  };
  const first = carry(null);
  if (first.waiting.every(({ causes }) => causes.every(({ sourceTerm }) => !sourceTerm))) return first.changed ? first : { ...first, record };
  return carry(await readBoth({ manifest, previous, reader: await openReader(), parseTurtle: await loadParser() }));
}

/**
 * Carries the published claims' evidence to a new extract, and returns the claims that it affects (B34, B35).
 * @param {{record: object|null, extract: ExtractData}} input The Graph record on the default branch, or null, and the new extract.
 * @returns {{record: object|null, changed: boolean, returned: ReturnedItem[], waiting: ReturnedItem[]}} As for returnTerms.
 */
export function returnClaims({ record, extract }) {
  if (!record) return { record, changed: false, returned: [], waiting: [] };
  const progress = structuredClone(record), { changed, returned } = carryEvidence({ progress, extract }), now = new Set(returned);
  const waiting = Object.values(progress.returnedForReview ?? {}).sort(byReturnedId);
  return { record: changed ? progress : record, changed, returned: waiting.filter(({ id }) => now.has(id)), waiting };
}
