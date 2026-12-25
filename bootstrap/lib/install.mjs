// Installs the tooling for a delivery scope into a checkout of the group repository (C1, B83, ADR 0001).
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { buildToolingManifest, sha256, SCOPES, PHASES, TOOLING_MANIFEST_FILE } from "../../tooling/scripts/import/lib/tooling-manifest.mjs";
import { canonicalJson } from "../../tooling/scripts/import/lib/canonical-json.mjs";
import { DIVISION_SOURCES, EXPORT_SOURCES, addressHoldsCredential, GROUP_CONFIG_FILE, parseGroupConfig } from "../../tooling/scripts/import/lib/group-config.mjs";
import { createStageReport } from "../../tooling/scripts/import/lib/stage-report.mjs";
import { defaultExec } from "../../tooling/scripts/import/lib/exec.mjs";

/** The Node.js line the vendored tooling runs on. */
export const NODE_LINE = "24";
const KIT_FILES = ["scripts/build-ontology.mjs", "ontology.config.json"];
const CONTENT_GLOB = "content/**";
/** The reader's note bootstrap installs at the root of every group repository, relative to tooling/ and to the group root. */
export const READER_NOTE_FILE = "READING.md";
/** The license notice installed with the tooling in every group repository, relative to tooling/ and to the group root. PolyForm Noncommercial requires it to accompany each copy. */
export const LICENSE_NOTICE_FILE = "scripts/import/LICENSE.md";
/** Paths bootstrap adds to ignorePaths in the group's ontology.config.json, so the group's own term check skips files the team does not own. */
export const IGNORED_PATHS = [CONTENT_GLOB, READER_NOTE_FILE];

/** Tooling paths for a repository source, in the form PHASE_FILES uses. PHASE_FILES gains it under the key ExportRepository. */
export const REPOSITORY_FILES = ["scripts/repository-export.mjs", "scripts/import/repository/", ".github/skills/repository-export/", ".github/PULL_REQUEST_TEMPLATE/export-repository.md"];

/** Tooling paths for a division source, in the form PHASE_FILES uses. PHASE_FILES gains it under the key ExportDivision. */
export const DIVISION_FILES = ["scripts/division-export.mjs", "scripts/import/division/", ".github/skills/division-export/", ".github/PULL_REQUEST_TEMPLATE/export-division.md"];

/**
 * Tooling paths per phase, relative to tooling/ and to the group repository root. A path ending in "/" means every file under that folder.
 * "common" is always installed.
 */
export const PHASE_FILES = {
  common: ["scripts/import/lib/", "scripts/import/gate/", "scripts/import/handoff/", "scripts/import-gate.mjs", "scripts/import-handoff.mjs", ".github/workflows/import-gate.yml", ".nvmrc", READER_NOTE_FILE, LICENSE_NOTICE_FILE],
  Export: ["scripts/confluence-export.mjs", "scripts/import/export/", "scripts/import/publish-export.mjs", ".github/workflows/import-export.yml", ".github/PULL_REQUEST_TEMPLATE/export.md"],
  ExportRepository: REPOSITORY_FILES,
  ExportDivision: DIVISION_FILES,
  Vocabulary: ["scripts/import-vocabulary.mjs", "scripts/import/extract/", ".github/skills/import-vocabulary/", ".github/PULL_REQUEST_TEMPLATE/vocabulary.md"],
  Graph: ["scripts/import-graph.mjs", "scripts/import/graph/", ".github/skills/import-graph/", ".github/PULL_REQUEST_TEMPLATE/graph.md"],
  Join: ["scripts/import-join.mjs", "scripts/import/join/", ".github/skills/import-join/", ".github/PULL_REQUEST_TEMPLATE/join.md"],
};

/** Where the import skills are shipped, under tooling/: the folder GitHub Copilot reads. */
const SKILLS_SOURCE = ".github/skills/";
/** The other agents' skill folders each import skill is also installed to, so Claude Code and other agents find it. */
export const SKILL_MIRRORS = [".claude/skills/", ".agents/skills/"];

/**
 * Tooling paths that an earlier release shipped and this one does not, in the form PHASE_FILES uses. An upgrade deletes only what isToolingPath recognises, so an entry that is dropped from PHASE_FILES is moved here. Left out, groups keep the old file, and an upgrade only takes it off their list.
 * A path under scripts/import/, or under a folder that PHASE_FILES still names, needs no entry.
 */
export const RETIRED_FILES = [];

/** The folder that holds nothing but the tooling's own code, in every release. */
const TOOLING_FOLDER = "scripts/import/";

/**
 * Whether a path is one that the tooling installs to, so that an upgrade may delete the file there. The list in import/tooling.json does not settle it: that file is in the group repository, and a hand edit or a bad merge can put any path in it.
 * A tooling path is a relative path in its normal form with "/": no empty, "." or ".." part, no backslash and no drive letter. It is also under scripts/import/, under a folder entry of PHASE_FILES or RETIRED_FILES or that folder's copy in a skill mirror, or it is one of their file entries.
 * @param {unknown} file A path as import/tooling.json lists it.
 * @returns {boolean} True for a tooling path.
 */
export function isToolingPath(file) {
  if (typeof file !== "string" || file.includes("\\") || /^[A-Za-z]:/.test(file) || file.split("/").some((part) => part === "" || part === "." || part === "..")) return false;
  if (file.startsWith(TOOLING_FOLDER)) return true;
  const places = [...Object.values(PHASE_FILES).flat(), ...RETIRED_FILES]
    .flatMap((entry) => (entry.startsWith(SKILLS_SOURCE) ? [entry, ...SKILL_MIRRORS.map((mirror) => mirror + entry.slice(SKILLS_SOURCE.length))] : [entry]));
  return places.some((entry) => (entry.endsWith("/") ? file.startsWith(entry) : file === entry));
}

/**
 * The file under tooling/ an installed path is copied from: the .github/skills/ original for a skill mirror, the same path otherwise.
 * @param {string} file An installed path relative to the group repository root, using "/".
 * @returns {string} The path relative to tooling/.
 */
export function toolingSource(file) {
  const mirror = SKILL_MIRRORS.find((prefix) => file.startsWith(prefix));
  return mirror ? SKILLS_SOURCE + file.slice(mirror.length) : file;
}

/** The kit's source graph root, unless the config already names one. */
export const SOURCE_GRAPH_ROOT = "docs/source-knowledge-graph";

/**
 * Runs the kit installer from the operator's kit checkout with the source graph option (B32):
 * node <kitCheckout>/bin/install-ontology.mjs --target <target> --with-source-graph
 * @param {{target: string, kitCheckout: string, exec?: import("../../tooling/scripts/import/lib/exec.mjs").Exec}} input The group checkout, the kit checkout and an injectable exec.
 * @returns {Promise<void>}
 * @throws {Error} The installer's stderr when it exits non-zero.
 */
export async function runKitInstaller({ target, kitCheckout, exec = defaultExec }) {
  const result = await exec("node", [join(kitCheckout, "bin/install-ontology.mjs"), "--target", target, "--with-source-graph"]);
  if (result.code !== 0) throw new Error(result.stderr.trim() || `the kit installer failed (exit ${result.code})`);
}

/**
 * Merges the source graph section into a kit config when the installer kept an existing config (B32): enabled true, root SOURCE_GRAPH_ROOT unless already set, and the kit's default evidence for any key not already set. Other keys the installer wrote are kept. The Graph source commit adds "content/**" to "selected-document" (ADR 0008); this does not.
 * @param {object} kit The parsed ontology.config.json; changed in place.
 * @returns {object} The same object.
 */
export function mergeSourceGraph(kit) {
  const ontologyPath = kit.ontologyPath ?? "docs/ontology.md";
  const defaults = {
    implementation: ["**"],
    test: ["**"],
    "selected-document": ["docs/**"],
    ontology: [ontologyPath, ontologyPath.replace(/\.md$/, ".ttl")],
    deployment: [],
  };
  const sourceGraph = { ...(kit.sourceGraph ?? {}) };
  sourceGraph.enabled = true;
  sourceGraph.root ??= SOURCE_GRAPH_ROOT;
  sourceGraph.evidence = { ...(sourceGraph.evidence ?? {}) };
  for (const [key, value] of Object.entries(defaults)) sourceGraph.evidence[key] ??= value;
  kit.sourceGraph = sourceGraph;
  return kit;
}

/** The source graph files the kit seeds from namespaceUri, under the graph root. */
const SEEDED_GRAPH_FILES = ["manifest.ttl", "nodes.ttl"];

/**
 * The HTTPS browser URL of a GitHub repository, as the kit's sourceGraph.repositoryUrl expects it (B32).
 * @param {string} repo "owner/name", or a git remote URL (https, with or without credentials and ".git", or "git@host:owner/name.git").
 * @returns {string} "https://<host>/<owner>/<name>", with "github.com" as the host for "owner/name"; "" when repo names no repository.
 */
export function repositoryBrowserUrl(repo) {
  const text = (repo ?? "").trim();
  const name = "[A-Za-z0-9_.-]+";
  const match = new RegExp(`^(${name})/(${name})$`).exec(text) ? [null, "github.com", ...text.split("/")]
    : new RegExp(`^https://(?:[^@/]+@)?([^/]+)/(${name})/(${name})$`).exec(text.replace(/\/$/, ""))
    ?? new RegExp(`^git@([^:]+):(${name})/(${name})$`).exec(text);
  if (!match) return "";
  const [, host, owner, repository] = match;
  return `https://${host}/${owner}/${repository.replace(/\.git$/, "")}`;
}

/**
 * Installs the kit's source graph into a group checkout for the full scope (B32): the install of a new group and an upgrade that widens to full.
 * The kit seeds manifest.ttl and nodes.ttl from ontology.config.json's namespaceUri as it stands when the installer runs, so the group namespace is written first.
 * Steps:
 * 1. Set namespaceUri to namespace in ontology.config.json, when both exist.
 * 2. Run the kit installer (runKitInstaller).
 * 3. Set namespaceUri again (the installer may have written the config), merge the source graph section (mergeSourceGraph), and set sourceGraph.repositoryUrl when it is empty.
 * 4. Point the ":" prefix of each seeded graph file this run created at namespace, for a config the installer wrote with its own namespace.
 * Seeded files that existed before the run are left alone: they are the group's.
 * @param {{target: string, kitCheckout: string, namespace?: string, repositoryUrl?: string, exec?: import("../../tooling/scripts/import/lib/exec.mjs").Exec}} input The group checkout, the kit checkout, the group namespace and repository browser URL ("" or absent to leave each unset), and an injectable exec.
 * @returns {Promise<void>}
 * @throws {Error} The installer's stderr when it fails, or a SyntaxError when ontology.config.json is not JSON.
 */
export async function installKitSourceGraph({ target, kitCheckout, namespace = "", repositoryUrl = "", exec = defaultExec }) {
  const kitPath = join(target, "ontology.config.json");
  const readKit = () => JSON.parse(readFileSync(kitPath, "utf8"));
  const writeKit = (kit) => writeFileSync(kitPath, `${JSON.stringify(kit, null, 2)}\n`);
  if (namespace && existsSync(kitPath)) writeKit({ ...readKit(), namespaceUri: namespace });
  const graphRoot = () => (existsSync(kitPath) ? readKit().sourceGraph?.root : undefined) ?? SOURCE_GRAPH_ROOT;
  const existedBefore = new Set(SEEDED_GRAPH_FILES.filter((name) => existsSync(join(target, graphRoot(), name))));

  await runKitInstaller({ target, kitCheckout, exec });

  if (!existsSync(kitPath)) return;
  const kit = readKit();
  if (namespace) kit.namespaceUri = namespace;
  mergeSourceGraph(kit);
  if (repositoryUrl && !kit.sourceGraph.repositoryUrl) kit.sourceGraph.repositoryUrl = repositoryUrl;
  writeKit(kit);
  if (!namespace) return;
  for (const name of SEEDED_GRAPH_FILES.filter((file) => !existedBefore.has(file))) {
    const path = join(target, kit.sourceGraph.root, name);
    if (existsSync(path)) writeFileSync(path, readFileSync(path, "utf8").replace(/^@prefix : <[^>]*> \./m, `@prefix : <${namespace}> .`));
  }
}

/** Every file under a folder, as paths relative to root using "/". */
function walk(root, relative) {
  return readdirSync(join(root, relative)).flatMap((name) => {
    const child = posix.join(relative, name);
    return statSync(join(root, child)).isDirectory() ? walk(root, child) : [child];
  });
}

/**
 * Expands PHASE_FILES for the given phases and sources into a sorted list of installed paths, with each skill listed under every mirror folder.
 * The Export phase's own list is installed for a Confluence source, and REPOSITORY_FILES for a repository source.
 * A division group gets the common files, every given phase's files except the Confluence Export's, and DIVISION_FILES (B52); a confluence-and-division group gets the Confluence phases' files and DIVISION_FILES.
 * @param {string} toolingRoot The tooling/ folder.
 * @param {string[]} phases Delivered phases.
 * @param {"confluence"|"repository"|"both"|"division"|"confluence-and-division"} [exportSource] The ExportSource; default "confluence".
 * @returns {string[]} Relative file paths in the group repository.
 * @throws {Error} "tooling file missing: <path>" when an entry does not exist under toolingRoot.
 */
export function listToolingFiles(toolingRoot, phases, exportSource = "confluence") {
  const files = new Set();
  let groups;
  if (exportSource === "division") groups = ["common", ...phases.filter((phase) => phase !== "Export"), "ExportDivision"];
  else if (exportSource === "confluence-and-division") groups = ["common", ...phases, "ExportDivision"];
  else {
    groups = ["common", ...phases.filter((phase) => phase !== "Export" || exportSource !== "repository")];
    if (phases.includes("Export") && exportSource !== "confluence") groups.push("ExportRepository");
  }
  for (const group of groups) {
    for (const entry of PHASE_FILES[group] ?? []) {
      const folder = entry.endsWith("/");
      const path = folder ? entry.slice(0, -1) : entry;
      const full = join(toolingRoot, path);
      if (!existsSync(full) || statSync(full).isDirectory() !== folder) throw new Error(`tooling file missing: ${entry}`);
      if (folder) for (const file of walk(toolingRoot, path)) files.add(file);
      else files.add(path);
    }
  }
  for (const file of [...files]) {
    if (!file.startsWith(SKILLS_SOURCE)) continue;
    for (const mirror of SKILL_MIRRORS) files.add(mirror + file.slice(SKILLS_SOURCE.length));
  }
  return [...files].sort();
}

/**
 * The given paths that a kit config's ignorePaths does not list yet.
 * @param {object} kit The parsed ontology.config.json.
 * @param {string[]} [paths] The paths to look for; default IGNORED_PATHS.
 * @returns {string[]} The missing ones, in the order given.
 */
export function missingIgnoredPaths(kit, paths = IGNORED_PATHS) {
  const ignored = kit.ignorePaths ?? [];
  return paths.filter((path) => !ignored.includes(path));
}

const READER_POINTER = `## Reading this repository

[${READER_NOTE_FILE}](${READER_NOTE_FILE}) says where the imported content, the record of what was exported, the reviewed vocabulary and the graph are, how to cite them, and how gaps show.
`;

/**
 * Adds a "Reading this repository" section linking READER_NOTE_FILE to the group repository's README.md.
 * Creates README.md with a "# <groupName>" heading first when it is absent. Leaves a README that already mentions READER_NOTE_FILE unchanged.
 * Existing README text is kept; the section is appended after it, separated by a blank line.
 * @param {{target: string, groupName: string}} input The group checkout and the ImportGroup's display name.
 * @returns {boolean} True when README.md was written.
 */
export function addReaderPointer({ target, groupName }) {
  const path = join(target, "README.md");
  if (!existsSync(path)) {
    writeFileSync(path, `# ${groupName}\n\n${READER_POINTER}`);
    return true;
  }
  const text = readFileSync(path, "utf8");
  if (text.includes(READER_NOTE_FILE)) return false;
  writeFileSync(path, `${text.replace(/\n*$/, "")}\n\n${READER_POINTER}`);
  return true;
}

/**
 * The problem with the inputs' source choice, or null.
 * @param {{exportSource?: string}|undefined} config The inputs' config.
 * @returns {string|null} A sentence that names the choice, or null when it may be installed.
 */
export function exportSourceProblem(config) {
  return [...EXPORT_SOURCES, ...DIVISION_SOURCES].includes(config?.exportSource) ? null : "exportSource is missing: choose confluence, repository or both, or division or confluence-and-division, in the inputs file's config.";
}

/**
 * Installs the tooling for a scope into a checkout of the group repository (B83).
 * Steps:
 * 1. Refuse an absent or invalid source choice, a credential in the address or an existing import/tooling.json.
 * 2. For the full scope, install the kit's source graph from kitCheckout with the group namespace and the repository's browser URL (installKitSourceGraph, B32), so a repository the /init-repo baseline set up without the source graph can take the full scope.
 * 3. Refuse when the kit is not installed (scripts/build-ontology.mjs or ontology.config.json missing).
 * 4. Copy the files.
 * 5. Write import/tooling.json with their SHA-256 hashes.
 * 6. Write confluence-import.json from inputs.config when it is absent.
 * 7. Write .github/CODEOWNERS naming only the owner team.
 * 8. Add "content/**" and READING.md to ignorePaths in ontology.config.json, and set namespaceUri when the config has a namespace.
 * 9. Add the reader's note pointer to README.md (addReaderPointer).
 * @param {{toolingRoot: string, target: string, scope: "first-slice"|"first-release"|"full", toolingVersion: string, inputs: import("./inputs.mjs").BootstrapInputs, acceptance?: boolean, kitCheckout?: string, exec?: import("../../tooling/scripts/import/lib/exec.mjs").Exec}} options Paths, scope, version, inputs, for a live acceptance install only the acceptance marker (ADR 0007), the kit checkout (required for "full") and an injectable exec.
 * @returns {Promise<{files: string[], report: import("../../tooling/scripts/import/lib/stage-report.mjs").StageReport}>} Installed tooling files and a report.
 * @throws {Error} For the refusals above, "--kit is required for the full scope" when kitCheckout is missing for "full", the installer's stderr when it fails, or a ConfigError from an invalid inputs.config.
 */
export async function installTooling({ toolingRoot, target, scope, toolingVersion, inputs, acceptance = false, kitCheckout, exec = defaultExec }) {
  const problem = exportSourceProblem(inputs.config);
  if (problem) throw new Error(problem);
  if (addressHoldsCredential(inputs.config.repository?.url)) throw new Error("repository.url holds a credential; remove it");
  if (existsSync(join(target, TOOLING_MANIFEST_FILE))) {
    throw new Error(`${target} is already bootstrapped; run upgrade to change its tooling or delivery scope.`);
  }
  if (scope === "full") {
    if (!kitCheckout) throw new Error("--kit is required for the full scope");
    const { namespace } = parseGroupConfig(JSON.stringify(inputs.config));
    await installKitSourceGraph({ target, kitCheckout, namespace, repositoryUrl: repositoryBrowserUrl(inputs.repo), exec });
  }
  const missingKit = KIT_FILES.filter((file) => !existsSync(join(target, file)));
  if (missingKit.length) {
    throw new Error(`The ontology kit is not installed in ${target} (${missingKit.join(" and ")} missing). Apply the /init-repo baseline first.`);
  }
  const delivered = SCOPES[scope];
  if (!delivered) throw new Error(`unknown delivery scope ${JSON.stringify(scope)}; expected one of ${Object.keys(SCOPES).join(", ")}`);
  const config = parseGroupConfig(JSON.stringify(inputs.config));

  const files = listToolingFiles(toolingRoot, delivered, inputs.config.exportSource);
  const hashes = {};
  for (const file of files) {
    mkdirSync(dirname(join(target, file)), { recursive: true });
    copyFileSync(join(toolingRoot, toolingSource(file)), join(target, file));
    hashes[file] = sha256(readFileSync(join(target, file)));
  }
  const manifest = buildToolingManifest({ scope, toolingVersion, node: NODE_LINE, files: hashes, acceptance });
  mkdirSync(dirname(join(target, TOOLING_MANIFEST_FILE)), { recursive: true });
  writeFileSync(join(target, TOOLING_MANIFEST_FILE), canonicalJson(manifest));

  if (!existsSync(join(target, GROUP_CONFIG_FILE))) writeFileSync(join(target, GROUP_CONFIG_FILE), canonicalJson(inputs.config));

  mkdirSync(join(target, ".github"), { recursive: true });
  writeFileSync(join(target, ".github/CODEOWNERS"), `* @${inputs.ownerTeam}\n`);
  const readmeWritten = addReaderPointer({ target, groupName: config.group.name });

  const kitPath = join(target, "ontology.config.json");
  const kit = JSON.parse(readFileSync(kitPath, "utf8"));
  kit.ignorePaths = [...(kit.ignorePaths ?? []), ...missingIgnoredPaths(kit)];
  if (config.namespace) kit.namespaceUri = config.namespace;
  writeFileSync(kitPath, `${JSON.stringify(kit, null, 2)}\n`);

  const deferred = PHASES.filter((phase) => !delivered.includes(phase));
  const report = createStageReport({
    stage: "Bootstrap install",
    outcome: "succeeded",
    summary: `Installed ${files.length} tooling files for the ${scope} scope. Phases available: ${delivered.join(", ")}. Deferred: ${deferred.join(", ") || "none"}.`,
    outputs: [TOOLING_MANIFEST_FILE, GROUP_CONFIG_FILE, ".github/CODEOWNERS", ...(readmeWritten ? ["README.md"] : [])],
    nextAction: "Commit and push the installed files, then run issues",
    role: "operator",
  });
  return { files, report };
}
