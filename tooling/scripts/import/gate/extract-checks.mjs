// The gate's checks of a repository export (C6; B17, B28, B47, B51). They read only the group repository: what the
// pages say has to agree with the manifest, and an earlier citation with a manifest that was merged.
import { ARCHITECTURE_TOPICS, TOPICS_VERSION } from "../lib/architecture-topics.mjs";
import { canonicalJson } from "../lib/canonical-json.mjs";
import { SCANNER_VERSION, scanText } from "../lib/content-scanner.mjs";
import { parseFrontMatter } from "../lib/front-matter.mjs";
import { suspectedSecrets } from "../lib/published-text.mjs";
import { REPOSITORY_MANIFEST_PATH, parseRepositoryManifest, validateRepositoryManifest } from "../lib/repository-manifest.mjs";
import { displayField } from "../lib/safe-text.mjs";
import { hostOf, sourceWebUrl } from "../lib/source-links.mjs";

/** @typedef {import("../lib/extract-store.mjs").ExtractData} ExtractData Everything in content/_repository/ at one revision. */
/** @typedef {import("../lib/extract-page.mjs").FactData} FactData One ExtractedFact. */
/** @typedef {import("../lib/repository-manifest.mjs").RepositoryManifest} RepositoryManifest The ExportManifest of a repository export. */

const short = (commit) => commit.slice(0, 7);

/**
 * A problem as it can be printed. One that is suspected of repeating a secret stays a problem, without its words.
 * @param {string} problem The problem.
 * @returns {string} The problem, or a fixed text in its place.
 */
export function withoutSecret(problem) {
  return scanText(problem).length ? "A problem is not shown, because it would repeat a suspected secret." : problem;
}

/**
 * Suspected secrets as problems that name the file and the rule and never the value.
 * @param {{path: string, rule: string}[]} found From suspectedSecrets or addedSecrets.
 * @returns {string[]} One problem for each.
 */
export function describeSecrets(found) {
  return found.map(({ path, rule }) => `${withoutSecret(displayField(path))}: a secret is suspected (${rule}).`);
}

/**
 * The suspected secrets in what a pull request publishes, as problems that name the file and the rule and never the value (B28, Q2).
 * @param {Map<string, string>} files Path to text.
 * @returns {string[]} One problem for each file and rule.
 */
export function secretProblems(files) {
  return describeSecrets(suspectedSecrets(files));
}

/** What is wrong with a current fact's citation, against the manifest of the same export. */
function citationProblem(citation, { source, byPath }) {
  const { commit, lines: [first, last], evidenceKind, lastChanged } = citation;
  const name = displayField(citation.path), entry = byPath.get(citation.path);
  if (commit !== source.commit) return `cites ${name} at ${short(commit)}, but the manifest's commit is ${short(source.commit)}`;
  if (!entry) return `cites ${name}, which the manifest does not list`;
  if (entry.outcome !== "exported") return `cites ${name}, which the manifest records as ${entry.outcome}`;
  if (last > entry.lines) return `cites ${name} lines ${first}–${last}, but it has ${entry.lines} ${entry.lines === 1 ? "line" : "lines"}`;
  if (evidenceKind !== entry.evidenceKind) return `shows ${name} as ${evidenceKind}, but the manifest says ${entry.evidenceKind}`;
  if (canonicalJson(lastChanged) !== canonicalJson(entry.lastChanged)) return `shows another last-changed date for ${name} than the manifest`;
  return null;
}

const supports = (manifest, { path, lines }) => manifest.paths.some((entry) => entry.path === path && entry.outcome === "exported" && lines[1] <= entry.lines);

async function supersededProblems(facts, mergedManifests) {
  const problems = [];
  for (const { id, citations } of facts) {
    for (const citation of citations) {
      const merged = await mergedManifests(citation.commit);
      if (!merged.some((manifest) => supports(manifest, citation))) {
        problems.push(`${id} cites ${displayField(citation.path)} at ${short(citation.commit)}, but no merged export at that commit supports it`);
      }
    }
  }
  return problems;
}

function topicProblems(current, gaps) {
  const answered = new Set(current.map(({ topic }) => topic));
  return ARCHITECTURE_TOPICS.flatMap(({ id }) => {
    if (answered.has(id) !== gaps.has(id)) return [];
    return [answered.has(id) ? `The topic ${id} has a gap and a fact` : `The topic ${id} has neither a fact nor a gap`];
  });
}

function searchProblems(facts, searches) {
  const searched = new Map(searches.map(({ fact, names, found }) => [fact, canonicalJson({ names, found })]));
  const problems = [...facts.values()]
    .filter(({ id, reference }) => (reference.names.length ? canonicalJson(reference) : undefined) !== searched.get(id))
    .map(({ id }) => `${id}'s note on references does not agree with the manifest`);
  for (const id of searched.keys()) if (!facts.has(id)) problems.push(`The manifest has a search for ${id}, which is not there`);
  if (searched.size !== searches.length) problems.push("The manifest has more than one search for a fact");
  return problems;
}

/** The source's web address may be left out, but must not lead anywhere else. */
function webProblems(files, source) {
  return [...files].flatMap(([path, text]) => {
    const { web = null } = path.endsWith(".md") ? parseFrontMatter(text.replaceAll("\r\n", "\n")).data : {};
    if (web === null || web === sourceWebUrl(source.url, hostOf(web) ?? "")) return [];
    return [`${displayField(path)}: its web address is not the source's`];
  });
}

/**
 * Every problem with the extract at a pull request's head, without access to the source (B17, B28, B47, B51, Q7):
 * - the manifest's accounting (validateRepositoryManifest), versions newer than the tooling's, and each failed path with its reason;
 * - a fact that is not superseded whose citation: names another commit than the manifest's; names a path not recorded as exported; ends beyond the path's line count; or shows another EvidenceKind or last-changed date than the manifest;
 * - a path recorded as exported that no such fact cites;
 * - a superseded fact's citation that no merged manifest at its commit supports as exported with those lines;
 * - a topic with neither a gap nor a fact that is not superseded, or with both;
 * - a reference note that does not agree with the manifest's searches, or a search without its fact;
 * - a disagreement that names a fact that is not there;
 * - a fact number that is not below nextFact;
 * - a page whose web address is neither null nor the source's;
 * - a suspected secret in any file, naming the file and the rule. A problem that would repeat one is shown without its words.
 * @param {{extract: ExtractData, files: Map<string, string>, mergedManifests: (commit: string) => Promise<RepositoryManifest[]>, accounting?: "repository"|"division"}} input The extract; the text of everything that the pull request publishes, by path: the files in content/_repository/, the progress files, the group config when it changed, and the pull request body under a name of its own; the merged manifests whose pinned commit is the one given; and the accounting passed to validateRepositoryManifest (default "repository").
 * @returns {Promise<string[]>} Problems in the order above.
 */
export async function checkExtract({ extract, files, mergedManifests, accounting = "repository" }) {
  const { manifest, facts, gaps } = extract;
  const { source, paths, searches, disagreements, nextFact } = manifest;
  const all = [...facts.values()], current = all.filter(({ superseded }) => !superseded);
  const byPath = new Map(paths.map((entry) => [entry.path, entry]));
  const problems = validateRepositoryManifest(manifest, { accounting }).map((problem) => `Manifest: ${problem}`);
  // A later export scans every path again only when its rules are newer than the version recorded here (B64).
  for (const [name, recorded, own] of [["topic list is", manifest.versions.topics, TOPICS_VERSION], ["secret rules are", manifest.versions.scanner, SCANNER_VERSION]]) {
    if (recorded > own) problems.push(`Manifest: its ${name} at version ${recorded}, but this tooling's is ${own}`);
  }
  for (const { path, outcome, reason } of paths) if (outcome === "failed") problems.push(`Failed path ${displayField(path)}: ${displayField(reason ?? "no reason")}`);
  for (const { id, citations } of current) {
    for (const citation of citations) {
      const problem = citationProblem(citation, { source, byPath });
      if (problem) problems.push(`${id} ${problem}`);
    }
  }
  const cited = new Set(current.flatMap(({ citations }) => citations.map(({ path }) => path)));
  for (const { path, outcome } of paths) if (outcome === "exported" && !cited.has(path)) problems.push(`${displayField(path)} is recorded as exported, but no fact cites it`);
  problems.push(...await supersededProblems(all.filter(({ superseded }) => superseded), mergedManifests));
  problems.push(...topicProblems(current, gaps), ...searchProblems(facts, searches));
  for (const id of new Set(disagreements.flatMap((each) => each.facts))) if (!facts.has(id)) problems.push(`In the manifest, a disagreement names ${id}, which is not there`);
  for (const { id } of all) if (Number(id.slice(1)) >= nextFact) problems.push(`${id} is not below the manifest's next fact number, ${nextFact}`);
  problems.push(...webProblems(files, source));
  return [...problems.map(withoutSecret), ...secretProblems(files)];
}

/**
 * Finds the merged manifests for a pinned commit, along the first parent only, so that drafts on a merged branch do not count (ADR 0014).
 * @param {import("../lib/git.mjs").Git} git A wrapper on the base checkout.
 * @param {string} base The base commit.
 * @returns {(commit: string) => Promise<RepositoryManifest[]>} The reader; it reads history once.
 */
export function mergedManifestReader(git, base) {
  let merged;
  const read = async () => {
    const commits = (await git.run("log", "--first-parent", "--format=%H", base, "--", REPOSITORY_MANIFEST_PATH)).split("\n").filter(Boolean);
    const manifests = [];
    for (const commit of commits) {
      try {
        manifests.push(parseRepositoryManifest(await git.show(commit, REPOSITORY_MANIFEST_PATH) ?? ""));
      } catch {
        // A manifest that does not parse supports nothing.
      }
    }
    return Map.groupBy(manifests, ({ source }) => source.commit);
  };
  return async (commit) => (await (merged ??= read())).get(commit) ?? [];
}
