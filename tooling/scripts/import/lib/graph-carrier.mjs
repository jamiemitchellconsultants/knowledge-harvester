// Keeps a published graph's records in step with the pages of a repository export (ADR 0014, B66). The claims stay as
// the owner team approved them, so it needs neither the division nor the RelationshipMasterList.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROGRESS_FILES } from "./extraction-records.mjs";
import { CLAIMS_FILE, CONTENT_COVERAGE, MANIFEST_TYPE, findGraphManifest } from "./graph-kit.mjs";
import { EXTRACT_FOLDER } from "./repository-manifest.mjs";

/** @typedef {import("./git.mjs").Git} Git A wrapper on the checkout that is carried. */
/** @typedef {Awaited<ReturnType<typeof import("./graph-kit.mjs").loadGraphKit>>} GraphKit The group's own kit modules. */
/** @typedef {import("../graph/writer.mjs").GraphBlock} GraphBlock A block in the kit's parsed form. */
/** @typedef {import("../graph/claims.mjs").GraphClaimData} GraphClaimData An accepted claim. */

/** Why a graph's records cannot be carried. The message holds only paths in the group repository and ids. */
export class GraphCarryError extends Error {}

const REFRESH = "kit:GraphRefreshRecord", EVIDENCE = "kit:GraphEvidence";
const pair = (objectType) => (predicate, object) => ({ predicate, object, objectType });
const iri = pair("iri"), text = pair("string"), integer = pair("integer");
const valueOf = (block, predicate) => block.pairs.find((each) => each.predicate === predicate)?.object;

/** The graph's settings in the kit's config, or null when the source graph is not enabled. */
function graphSettings(cwd) {
  const file = join(cwd, "ontology.config.json");
  const settings = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).sourceGraph : null;
  return settings?.enabled === true ? settings : null;
}

/**
 * Whether a checkout has a published graph that covers content/**: sourceGraph is enabled, and the claims file holds that coverage.
 * @param {{cwd: string, kit: GraphKit|null}} input The checkout and the loaded kit, or null when the group has none.
 * @returns {boolean} True when the graph must be carried.
 */
export function graphCoversContent({ cwd, kit }) {
  const settings = kit && graphSettings(cwd);
  if (!settings) return false;
  const path = `${settings.root}/${CLAIMS_FILE}`;
  if (!existsSync(join(cwd, path))) return false;
  return kit.parseGraphTurtle(readFileSync(join(cwd, path), "utf8"), path).blocks.some((block) => (
    block.type === "kit:GraphCoverage" && valueOf(block, "kit:pathSelector") === CONTENT_COVERAGE.selector && valueOf(block, "kit:status") === "kit:covered"));
}

/** Each extract file's blob id in the index. */
async function stagedBlobs(git) {
  const entries = (await git.run("ls-files", "-s", "-z", "--", EXTRACT_FOLDER)).split("\0").filter(Boolean);
  return new Map(entries.map((entry) => /^\S+ (\S+) \d\t([\s\S]+)$/.exec(entry)).map(([, blob, path]) => [path, blob]));
}

/** Points an evidence block at its citation's lines in the file as it now is. ":evidence-<claim>-<n>" is citation n of the claim. */
function moveEvidence(block, { path, blob, claims }) {
  const [, id, number] = /^:evidence-(.+)-(\d+)$/.exec(block.subject) ?? [];
  const citation = claims.find((claim) => claim.id === id)?.citations[number - 1];
  if (citation?.path !== path) throw new GraphCarryError(`the published graph's ${block.subject} cites ${path}, but ${PROGRESS_FILES.Graph} does not`);
  block.pairs = [
    ...block.pairs.filter(({ predicate }) => !["kit:startLine", "kit:endLine", "kit:blobId"].includes(predicate)),
    integer("kit:startLine", citation.startLine), integer("kit:endLine", citation.endLine), text("kit:blobId", blob),
  ];
}

/**
 * Updates a published graph's records in place after files under content/_repository/ changed (ADR 0014, B66). It reads blob ids from the index, so stage the files first.
 * - Each added or changed file gets a refresh record with its blob id. Its outcome is kit:graph-updated when evidence cites it, otherwise kit:no-fact-change. A file that did not change may be named too: its record stays the same, or is added when a graph that merged beside an export left it out.
 * - Each deleted file's record becomes kit:deleted 1, and so does one whose file has gone already.
 * - Each evidence block on a changed file gets that file's blob id, and the lines of the matching citation in the Graph record: ":evidence-<claim>-<n>" is citation n of the claim.
 * - The graph manifest lists every refresh record in the claims file.
 * It adds and removes no node, assertion, relationship or coverage, and reads neither the division nor the RelationshipMasterList. Running it twice changes nothing.
 * @param {{cwd: string, git: Git, kit: GraphKit, changed: string[], deleted: string[], claims: GraphClaimData[]}} input The checkout, a wrapper, the kit, the files' paths, and the accepted claims of the Graph record after carryEvidence.
 * @returns {Promise<string[]>} The graph files written, sorted.
 * @throws {GraphCarryError} When evidence on a changed file has no citation in the Graph record, or a file named as changed is not staged.
 */
export async function carryGraph({ cwd, git, kit, changed, deleted, claims }) {
  const { root } = graphSettings(cwd), claimsPath = `${root}/${CLAIMS_FILE}`;
  const graph = kit.parseGraphTurtle(readFileSync(join(cwd, claimsPath), "utf8"), claimsPath);
  const blobs = await stagedBlobs(git), cited = new Set(), moved = new Set(changed);
  for (const block of graph.blocks.filter(({ type }) => type === EVIDENCE)) {
    const path = valueOf(block, "kit:path");
    cited.add(path);
    if (moved.has(path)) moveEvidence(block, { path, blob: blobs.get(path), claims });
  }

  const records = new Map(graph.blocks.filter(({ type }) => type === REFRESH).map((block) => [block.subject, block]));
  const record = (path, ...state) => {
    const subject = kit.refreshIdFor(path);
    const outcome = iri("kit:reviewOutcome", cited.has(path) ? "kit:graph-updated" : "kit:no-fact-change");
    records.set(subject, { subject, type: REFRESH, pairs: [text("kit:path", path), ...state, outcome] });
  };
  const recorded = [...records.values()].map((block) => valueOf(block, "kit:path"));
  for (const path of [...deleted, ...recorded.filter((each) => each.startsWith(`${EXTRACT_FOLDER}/`) && !blobs.has(each))]) record(path, integer("kit:deleted", 1));
  for (const path of changed) {
    if (!blobs.has(path)) throw new GraphCarryError(`${path} is not staged`);
    record(path, text("kit:blobId", blobs.get(path)));
  }
  writeFileSync(join(cwd, claimsPath), kit.formatGraphTurtle({ namespace: graph.namespace, blocks: [...graph.blocks.filter(({ type }) => type !== REFRESH), ...records.values()] }));

  const { path: manifestPath, graph: manifest } = findGraphManifest({ cwd, root, kit });
  const whole = manifest.blocks.find(({ type }) => type === MANIFEST_TYPE);
  const listed = new Set(whole.pairs.filter(({ predicate }) => predicate === "kit:refreshRecord").map(({ object }) => object));
  whole.pairs.push(...[...records.keys()].filter((subject) => !listed.has(subject)).map((subject) => iri("kit:refreshRecord", subject)));
  writeFileSync(join(cwd, manifestPath), kit.formatGraphTurtle(manifest));
  return [claimsPath, manifestPath].sort();
}
