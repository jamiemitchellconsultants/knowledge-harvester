// The one place that reads, checks and lays out content/_repository/ (C20, ADR 0011), for the helper, the gate and
// the later phases alike.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ARCHITECTURE_TOPICS } from "./architecture-topics.mjs";
import { scanText } from "./content-scanner.mjs";
import { WITHHELD_NOTICE, parseExtractPage, renderExtractPage } from "./extract-page.mjs";
import { EXTRACT_FOLDER, REPOSITORY_MANIFEST_PATH, parseRepositoryManifest, serializeRepositoryManifest } from "./repository-manifest.mjs";
import { displayField } from "./safe-text.mjs";

/** @typedef {import("./extract-page.mjs").FactData} FactData One ExtractedFact. */
/** @typedef {import("./extract-page.mjs").GapData} GapData One KnowledgeGap. */
/** @typedef {import("./repository-manifest.mjs").RepositoryManifest} RepositoryManifest The ExportManifest of a repository export. */
/** @typedef {{manifest: RepositoryManifest, facts: Map<string, FactData>, gaps: Map<string, GapData>, pageOf: Map<string, string>, lineRanges: Map<string, [number, number]>}} ExtractData Everything in content/_repository/ at one revision: pageOf maps a fact id to its page, and lineRanges to its block's first and last line there. */
/** @typedef {{list: () => Promise<string[]>, read: (path: string) => Promise<string|null>}} ExtractFiles Where an extract's files come from; list gives every path under EXTRACT_FOLDER. */

/** The most facts a new fact can find on a page it is added to. */
export const FACTS_PER_PAGE = 40;

const pagePath = (topic, number) => `${EXTRACT_FOLDER}/${topic}-${String(number).padStart(2, "0")}.md`;

/**
 * The extract's files at a revision.
 * @param {import("./git.mjs").Git} git A wrapper on the group repository.
 * @param {string} revision A commit or ref.
 * @returns {ExtractFiles} The files.
 */
export function extractAtRevision(git, revision) {
  return {
    list: async () => (await git.run("ls-tree", "-r", "-z", "--name-only", "--full-tree", revision, "--", EXTRACT_FOLDER)).split("\0").filter(Boolean),
    read: (path) => git.show(revision, path),
  };
}

/**
 * The extract's files in a checkout.
 * @param {string} cwd The checkout.
 * @returns {ExtractFiles} The files.
 */
export function extractInFolder(cwd) {
  const unlessMissing = (read, otherwise) => {
    try {
      return read();
    } catch (error) {
      if (error.code === "ENOENT") return otherwise;
      throw error;
    }
  };
  const walk = (folder) => readdirSync(join(cwd, folder), { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? walk(`${folder}/${entry.name}`) : [`${folder}/${entry.name}`]));
  return {
    list: async () => unlessMissing(() => walk(EXTRACT_FOLDER), []),
    read: async (path) => unlessMissing(() => readFileSync(join(cwd, path), "utf8"), null),
  };
}

/**
 * Loads and checks an extract. Every page and the manifest must parse, and be written as the export writes them; pages must be named "<topic>-<nn>.md" and say the same topic and number; each fact id and topic gap appears once; the repository and commit on every page are the manifest's; and there is no other file.
 * @param {ExtractFiles} files Where to read.
 * @returns {Promise<ExtractData|null>} The extract, or null when there is no manifest and no page.
 * @throws {Error} "<path>: <problem>" for the first file that is wrong.
 */
export async function loadExtract(files) {
  const listed = new Set(await files.list());
  if (!listed.size) return null;
  const refuse = (path, problem) => { throw new Error(`${displayField(path)}: ${problem}`); };
  const parse = async (path, parser) => {
    const text = await files.read(path);
    if (text === null) refuse(path, "could not be read");
    try {
      return parser(text);
    } catch (error) {
      return refuse(path, error.message);
    }
  };
  const pattern = new RegExp(`^${EXTRACT_FOLDER}/(${ARCHITECTURE_TOPICS.map(({ id }) => id).join("|")})-(\\d{2,})\\.md$`);
  const pages = [];
  for (const path of [...listed].sort()) {
    const [, topic, digits] = pattern.exec(path) ?? [];
    if (path === REPOSITORY_MANIFEST_PATH) continue;
    if (!topic || path !== pagePath(topic, Number(digits)) || !Number(digits)) refuse(path, "does not belong here");
    pages.push({ path, topic, number: Number(digits) });
  }
  if (!listed.has(REPOSITORY_MANIFEST_PATH)) throw new Error(`${REPOSITORY_MANIFEST_PATH} is missing`);
  const manifest = await parse(REPOSITORY_MANIFEST_PATH, (text) => {
    const parsed = parseRepositoryManifest(text);
    // A repeated field would show a reader one value and the parser another.
    if (text.replaceAll("\r\n", "\n") !== serializeRepositoryManifest(parsed)) throw new Error("it is not written as the export writes it");
    return parsed;
  });
  const facts = new Map(), gaps = new Map(), pageOf = new Map(), ranges = new Map();
  const order = new Map(ARCHITECTURE_TOPICS.map(({ id }, index) => [id, index]));
  for (const { path, topic, number } of pages.sort((a, b) => order.get(a.topic) - order.get(b.topic) || a.number - b.number)) {
    const { page, lineRanges } = await parse(path, parseExtractPage);
    if (page.topic !== topic || page.page !== number) refuse(path, "its topic and page number are not those in its name");
    if (page.repository !== manifest.source.url) refuse(path, "its repository is not the manifest's");
    if (page.commit !== manifest.source.commit) refuse(path, "its commit is not the manifest's");
    if (page.gap && number !== 1) refuse(path, "only a topic's first page holds its gap");
    if (page.gap) gaps.set(topic, page.gap);
    for (const fact of page.facts) {
      if (facts.has(fact.id)) refuse(path, `${fact.id} appears more than once`);
      facts.set(fact.id, fact);
      pageOf.set(fact.id, path);
      ranges.set(fact.id, lineRanges.get(fact.id));
    }
  }
  return { manifest, facts, gaps, pageOf, lineRanges: ranges };
}

const byNumber = (a, b) => a.id.slice(1) - b.id.slice(1);

/**
 * A fact's statement as it may be shown now: one that was withheld since the revision it is read from, or that newer rules suspect, is not repeated (B69).
 * @param {FactData} fact The fact at the revision that is shown.
 * @param {ExtractData|null} current The extract as it is now.
 * @returns {string} The statement, or WITHHELD_NOTICE.
 */
export function shownStatement({ id, statement }, current) {
  return current?.facts.get(id)?.statement === WITHHELD_NOTICE || scanText(statement).length ? WITHHELD_NOTICE : statement;
}

/** One topic's facts by page: index 0 is the first page. */
function layoutTopic(facts, previous) {
  const pages = [[]];
  const current = new Map(facts.map((fact) => [fact.id, fact]));
  for (const id of previous?.facts.keys() ?? []) {
    if (!current.has(id)) continue;
    const index = Number(/-(\d+)\.md$/.exec(previous.pageOf.get(id))[1]) - 1;
    while (pages.length <= index) pages.push([]);
    pages[index].push(current.get(id));
  }
  for (const fact of facts.filter(({ id }) => !previous?.facts.has(id)).sort(byNumber)) {
    const replaces = ({ superseded }) => superseded?.replacements.includes(fact.id);
    const page = pages.find((each) => each.some(replaces));
    if (page) {
      // After the fact it replaces, and after the replacements that are already there.
      const replaced = page.find(replaces);
      let at = page.indexOf(replaced) + 1;
      while (at < page.length && replaced.superseded.replacements.includes(page[at].id)) at++;
      page.splice(at, 0, fact);
      continue;
    }
    if (pages.at(-1).length >= FACTS_PER_PAGE) pages.push([]);
    pages.at(-1).push(fact);
  }
  return pages;
}

/**
 * Lays facts and gaps out on pages (ADR 0011).
 * - A fact that was published stays on its page, in its place.
 * - A replacement goes straight after the fact it replaces, even on a full page.
 * - Any other new fact goes at the end of its topic's last page, or on a new page when that one has FACTS_PER_PAGE facts.
 * - Every topic has a first page, which holds its gap. A later page that no fact is left on goes.
 * @param {{facts: FactData[], gaps: GapData[], source: {url: string, commit: string}, web: string|null, previous: ExtractData|null}} input What to lay out, and the published extract.
 * @returns {Map<string, import("./extract-page.mjs").PageData>} Pages by path, in topic then page order.
 */
export function layoutPages({ facts, gaps, source, web, previous }) {
  const pages = new Map();
  for (const { id: topic } of ARCHITECTURE_TOPICS) {
    const gap = gaps.find((each) => each.topic === topic) ?? null;
    for (const [index, onPage] of layoutTopic(facts.filter((fact) => fact.topic === topic), previous).entries()) {
      if (index > 0 && !onPage.length) continue;
      pages.set(pagePath(topic, index + 1), { repository: source.url, web, commit: source.commit, topic, page: index + 1, gap: index ? null : gap, facts: onPage });
    }
  }
  return pages;
}

/**
 * The text of every file of an extract, with the manifest.
 * @param {{manifest: RepositoryManifest, pages: Map<string, import("./extract-page.mjs").PageData>}} input The manifest and the pages.
 * @returns {Map<string, string>} Path to text.
 */
export function renderExtract({ manifest, pages }) {
  const files = new Map([...pages].map(([path, page]) => [path, renderExtractPage(page)]));
  return files.set(REPOSITORY_MANIFEST_PATH, serializeRepositoryManifest(manifest));
}
