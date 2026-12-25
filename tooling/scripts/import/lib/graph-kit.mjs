// Loads the group repository's own kit source graph modules at run time (ADR 0008), and finds the import's part of the
// graph. It lives in lib/ because every delivery scope installs lib/, and the Graph tooling, a repository export and the
// gate all need it.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";

const TURTLE_MODULE = "scripts/source-graph-turtle.mjs";
const MODEL_MODULE = "scripts/source-graph-model.mjs";
const KIT_MODULES = [TURTLE_MODULE, MODEL_MODULE];
const SCHEMA_FILE = "graph-schema.ttl";

/** The type of the one block that describes the whole graph. */
export const MANIFEST_TYPE = "kit:SourceKnowledgeGraph";
/** The import's own claims file under the graph root. It holds the nodes, evidence, assertions, local relationship definitions, coverage and refresh records. */
export const CLAIMS_FILE = "import-claims.ttl";
/** The coverage the import adds (ADR 0008): every exported file is covered source. */
export const CONTENT_COVERAGE = { subject: ":coverage-import-content", selector: "content/**", priority: 100 };

/**
 * Loads the group repository's own kit source graph modules at run time. The kit installs scripts/source-graph-turtle.mjs and scripts/source-graph-model.mjs with --with-source-graph.
 * @param {string} cwd Repository root.
 * @returns {Promise<{parseGraphTurtle: (text: string, file?: string) => {namespace: string, blocks: import("../graph/writer.mjs").GraphBlock[]}, formatGraphTurtle: (graph: {namespace: string, blocks: import("../graph/writer.mjs").GraphBlock[]}) => string, coreRelationships: string[], refreshIdFor: (path: string) => string}>} The kit's parser and formatter, its CORE.relationships ("kit:<name>" values) and its refresh record IRI function.
 * @throws {Error} "The ontology kit's source graph is not installed: scripts/<file> is missing" when either module is absent.
 */
export async function loadGraphKit(cwd) {
  for (const module of KIT_MODULES) {
    if (!existsSync(join(cwd, module))) throw new Error(`The ontology kit's source graph is not installed: ${module} is missing`);
  }
  const turtle = await import(pathToFileURL(join(cwd, TURTLE_MODULE)).href);
  const model = await import(pathToFileURL(join(cwd, MODEL_MODULE)).href);
  return {
    parseGraphTurtle: turtle.parseGraphTurtle,
    formatGraphTurtle: turtle.formatGraphTurtle,
    coreRelationships: [...model.CORE.relationships],
    refreshIdFor: model.refreshIdFor,
  };
}

/**
 * Whether the kit's source graph is installed, so that loadGraphKit can load it.
 * @param {string} cwd Repository root.
 * @returns {boolean} True when both of its modules are there.
 */
export function hasGraphKit(cwd) {
  return KIT_MODULES.every((module) => existsSync(join(cwd, module)));
}

/** Every .ttl file under a folder, as repo-relative paths using "/". */
function turtleFiles(cwd, relative) {
  const full = join(cwd, relative);
  if (!existsSync(full)) return [];
  return readdirSync(full, { withFileTypes: true }).flatMap((entry) => {
    const child = posix.join(relative, entry.name);
    if (entry.isDirectory()) return turtleFiles(cwd, child);
    return entry.name.endsWith(".ttl") ? [child] : [];
  }).sort();
}

/**
 * The Turtle files of the graph at a revision, as the kit's loadGraph reads them: every .ttl file under the graph root but the schema. Whatever one of them holds is part of the published graph, whichever file it is.
 * @param {import("./git.mjs").Git} git The wrapper.
 * @param {string} revision The commit.
 * @param {string} root The graph root, such as docs/source-knowledge-graph.
 * @returns {Promise<string[]>} Their repo-relative paths, sorted; empty when the root is not there.
 */
export async function graphFilesAt(git, revision, root) {
  const listed = (await git.run("ls-tree", "-r", "-z", "--name-only", "--full-tree", revision, "--", root)).split("\0").filter(Boolean);
  return listed.filter((path) => path.startsWith(`${root}/`) && path.endsWith(".ttl") && path !== `${root}/${SCHEMA_FILE}`).sort();
}

/**
 * Finds the file that holds the graph's one kit:SourceKnowledgeGraph block.
 * @param {{cwd: string, root: string, kit: Awaited<ReturnType<typeof loadGraphKit>>}} input The checkout, the graph root and the loaded kit.
 * @returns {{path: string, graph: {namespace: string, blocks: import("../graph/writer.mjs").GraphBlock[]}}} Its path and parsed content.
 * @throws {Error} "No kit:SourceKnowledgeGraph block exists under <root>: install the kit's source graph first" when there is none.
 */
export function findGraphManifest({ cwd, root, kit }) {
  for (const path of turtleFiles(cwd, root)) {
    if (path === `${root}/${SCHEMA_FILE}` || path === `${root}/${CLAIMS_FILE}`) continue;
    const graph = kit.parseGraphTurtle(readFileSync(join(cwd, path), "utf8"), path);
    if (graph.blocks.some((block) => block.type === MANIFEST_TYPE)) return { path, graph };
  }
  throw new Error(`No ${MANIFEST_TYPE} block exists under ${root}: install the kit's source graph first`);
}
