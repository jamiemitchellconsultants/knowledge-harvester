// Upgrades the tooling in a bootstrapped group repository (C1, B37): only the files the tooling owns are ever
// added, replaced or removed. import/tooling.json records them, but it is a file in the group repository, so a
// path is deleted only when it is also a place the tooling installs to (isToolingPath), and a file that the
// tooling never installed is named before it is replaced (B64). Besides those, an upgrade writes the group
// config only when it adds a source repository, and ontology.config.json only to ignore the reader's note.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildToolingManifest, deliveredPhases, parseToolingManifest, sha256, SCOPES, TOOLING_MANIFEST_FILE } from "../../tooling/scripts/import/lib/tooling-manifest.mjs";
import { canonicalJson } from "../../tooling/scripts/import/lib/canonical-json.mjs";
import { ConfigError, DIVISION_SOURCES, EXPORT_SOURCES, GROUP_CONFIG_FILE, isDivisionDerived, missingDivisionPreconditions, missingRepositoryPreconditions, parseGroupConfig, sourcesOf } from "../../tooling/scripts/import/lib/group-config.mjs";
import { displayField } from "../../tooling/scripts/import/lib/safe-text.mjs";
import { isToolingPath, listToolingFiles, missingIgnoredPaths, NODE_LINE, READER_NOTE_FILE, toolingSource } from "./install.mjs";

/** @typedef {import("../../tooling/scripts/import/lib/group-config.mjs").RepositorySettings} RepositorySettings The group config's repository section. */
/** @typedef {{investigationReference: string, repository: RepositorySettings}} RepositoryAddition The operator's settings for the SourceRepository to add. */
/**
 * @typedef {object} UpgradePlan
 * @property {string} scope The scope after the upgrade.
 * @property {string[]} add Tooling files new in this version or scope. None of them replaces a file with other content.
 * @property {string[]} replace Tooling files whose content changes, with every file in groupFiles.
 * @property {string[]} remove Tooling files no longer shipped for the scope. Each is a tooling path (isToolingPath).
 * @property {string[]} locallyEdited Files in replace or remove that import/tooling.json records, whose content on disk differs from the hash recorded at install (B64).
 * @property {string[]} groupFiles Files at a path that this upgrade starts to ship and import/tooling.json does not record, whose content on disk is not the tooling's: the group's own files, which the upgrade replaces (B64).
 * @property {string[]} notOwned Paths that import/tooling.json records, that this version does not ship and that are not tooling paths. The upgrade leaves the files as they are and takes the paths off the list (B37).
 * @property {string|null} configText The group config with the SourceRepository added (B4), or null when the upgrade leaves the file alone.
 * @property {"repository"|"division"|"confluence"|null} adds Which source the upgrade adds to the group config, or null.
 * @property {string[]} ignore Paths to add to ignorePaths in ontology.config.json: [READER_NOTE_FILE] when the upgrade ships it and the config does not list it, otherwise empty. Empty when ontology.config.json is absent.
 */

const KIT_CONFIG_FILE = "ontology.config.json";

/**
 * Reads the kit config.
 * @param {string} path Its path.
 * @returns {object} The parsed config.
 * @throws {Error} "ontology.config.json is not JSON: <reason>" when it cannot be parsed.
 */
function readKitConfig(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${KIT_CONFIG_FILE} is not JSON: ${error.message}`);
  }
}

/** The installed manifest, or an error naming what is missing. */
function readInstalled(target) {
  const path = join(target, TOOLING_MANIFEST_FILE);
  if (!existsSync(path)) throw new Error(`not bootstrapped: ${TOOLING_MANIFEST_FILE} is missing`);
  return parseToolingManifest(readFileSync(path, "utf8"));
}

/**
 * The ExportSource in the checkout's group config; "confluence" when the config has none (B3). Only this field is read, so an upgrade still works while another setting is wrong.
 * It never guesses: a wrong source would remove the tooling of the right one.
 */
function installedSource(target) {
  let source;
  try {
    source = JSON.parse(readFileSync(join(target, GROUP_CONFIG_FILE), "utf8")).exportSource ?? "confluence";
  } catch {
    // Reported below, with any value that is not an ExportSource.
  }
  if (![...EXPORT_SOURCES, ...DIVISION_SOURCES].includes(source)) {
    throw new Error(`cannot tell which sources this group uses: ${GROUP_CONFIG_FILE} is missing, is not a JSON object or has an unknown exportSource`);
  }
  return source;
}

const ADDITION_FIELDS = ["investigationReference", "repository"], REPOSITORY_FIELDS = ["url", "revision", "paths"];
/** What the owner team fills in before its first export, so an upgrade does not ask the operator for it. */
const TEAM_FIELDS = ["signOffReference", "modelApprovalReference"];

/** Fields that no setting has, so that a mistyped one is not dropped in silence. */
function unknownFields(value, known, prefix = "") {
  return value && typeof value === "object" ? Object.keys(value).filter((key) => !known.includes(key)).map((key) => `unknown field ${prefix}${key}`) : [];
}

/**
 * Checks and prepares the addition of a SourceRepository (B4).
 * @param {{configText: string, addition: RepositoryAddition}} input The group config as it is, and the operator's settings.
 * @returns {{configText: string} | {refused: string}} The new text: the same object with exportSource "both", investigationReference and repository, as canonical JSON. Refused when the group already has a repository source, when it has division evidence (B3), or for an unknown field or anything missingRepositoryPreconditions names except modelApprovalReference and signOffReference.
 */
export function addRepositorySource({ configText, addition }) {
  const refuse = (problems) => ({ refused: `the source repository cannot be added: ${problems.join("; ")}` });
  let before;
  try {
    before = JSON.parse(configText);
    if (sourcesOf(before).includes("repository")) return refuse(["this group already has a source repository"]);
    if (isDivisionDerived(before)) return refuse(["this group has division evidence, and a group holds one repository extract, so a repository export for this system goes in a new group of its own"]);
  } catch {
    return refuse([`${GROUP_CONFIG_FILE} is not a JSON object`]);
  }
  if (!addition || typeof addition !== "object" || Array.isArray(addition)) return refuse(["its settings must be a JSON object with investigationReference and repository"]);
  const { investigationReference, repository } = addition;
  const after = { ...before, exportSource: "both", investigationReference, repository };
  const problems = [...unknownFields(addition, ADDITION_FIELDS), ...unknownFields(repository, REPOSITORY_FIELDS, "repository.")];
  try {
    problems.push(...missingRepositoryPreconditions(parseGroupConfig(JSON.stringify(after))).filter((field) => !TEAM_FIELDS.includes(field)));
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    problems.push(...error.problems);
  }
  return problems.length ? refuse(problems) : { configText: canonicalJson(after) };
}

/** @typedef {{repository: string, sourceId: string}} DivisionAddition The operator's settings for division evidence to add (B2). */

const DIVISION_FIELDS = ["repository", "sourceId"];

/**
 * Checks and prepares the addition of division evidence to a Confluence group (B2, B3).
 * @param {{configText: string, addition: DivisionAddition}} input The group config as it is, and the operator's settings.
 * @returns {{configText: string} | {refused: string}} The new text: the same object with exportSource "confluence-and-division" and divisionEvidence {repository, sourceId}, as canonical JSON. Refused for a group with a repository export (B3), one that already has division evidence, an unknown field, or anything missingDivisionPreconditions names.
 */
export function addDivisionSource({ configText, addition }) {
  const refuse = (problems) => ({ refused: `division evidence cannot be added: ${problems.join("; ")}` });
  let before;
  try {
    before = JSON.parse(configText);
  } catch {
    before = null;
  }
  if (!before || typeof before !== "object" || Array.isArray(before)) return refuse([`${GROUP_CONFIG_FILE} is not a JSON object`]);
  if (sourcesOf(before).includes("repository")) return refuse(["this group has a repository export, and a group holds one repository extract, so division evidence for this system goes in a new group of its own"]);
  if (isDivisionDerived(before)) return refuse(["this group already has division evidence"]);
  if (!addition || typeof addition !== "object" || Array.isArray(addition)) return refuse(["its settings must be a JSON object with repository and sourceId"]);
  const after = { ...before, exportSource: "confluence-and-division", divisionEvidence: { repository: addition.repository, sourceId: addition.sourceId } };
  const problems = unknownFields(addition, DIVISION_FIELDS, "divisionEvidence.");
  try {
    problems.push(...missingDivisionPreconditions(parseGroupConfig(JSON.stringify(after))));
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    problems.push(...error.problems);
  }
  return problems.length ? refuse(problems) : { configText: canonicalJson(after) };
}

/** @typedef {{confluence: object, modelApprovalReference?: string}} ConfluenceAddition The operator's settings for a Confluence export to add to a division group (B63): the confluence section a Confluence group has, and optionally the model approval reference. */

const CONFLUENCE_ADDITION_FIELDS = ["confluence", "modelApprovalReference"];

/**
 * Checks and prepares the addition of a Confluence export to a division group (B63).
 * @param {{configText: string, addition: ConfluenceAddition}} input The group config as it is, and the operator's settings.
 * @returns {{configText: string} | {refused: string}} The new text: the same object with exportSource "confluence-and-division", the confluence section and, when given, modelApprovalReference, as canonical JSON; divisionEvidence is kept as it is. Refused for a group whose exportSource is not division, an unknown field, or anything parseGroupConfig names.
 */
export function addConfluenceSource({ configText, addition }) {
  const refuse = (problems) => ({ refused: `The Confluence export cannot be added: ${problems.join("; ")}.` });
  let before;
  try {
    before = parseGroupConfig(configText);
  } catch (error) {
    if (error instanceof ConfigError) return refuse(error.problems);
    throw error;
  }
  if (before.exportSource !== "division") return refuse([`only a division group takes a Confluence export this way; this group's exportSource is ${before.exportSource ?? "confluence"}`]);
  const unknown = Object.keys(addition ?? {}).filter((key) => !CONFLUENCE_ADDITION_FIELDS.includes(key));
  if (unknown.length) return refuse(unknown.map((key) => `unknown field ${key}`));
  const after = { ...JSON.parse(configText), exportSource: "confluence-and-division", confluence: addition.confluence, ...(addition.modelApprovalReference ? { modelApprovalReference: addition.modelApprovalReference } : {}) };
  const text = canonicalJson(after);
  try {
    parseGroupConfig(text);
  } catch (error) {
    if (error instanceof ConfigError) return refuse(error.problems);
    throw error;
  }
  return { configText: text };
}

/** What an upgrade calls each source it can add to the group config. */
export const ADDED = { repository: "the source repository", division: "division evidence", confluence: "a Confluence export" };

/** The SHA-256 of a file, or null when it does not exist. */
const hashOf = (path) => (existsSync(path) ? sha256(readFileSync(path)) : null);

/**
 * The delivery scope a manifest records: the first key of SCOPES whose phases equal the delivered phases.
 * @param {import("../../tooling/scripts/import/lib/tooling-manifest.mjs").ToolingManifest} manifest The manifest.
 * @returns {string} The scope.
 * @throws {Error} When no scope delivers exactly those phases.
 */
export function installedScope(manifest) {
  const delivered = deliveredPhases(manifest).join(",");
  const scope = Object.keys(SCOPES).find((name) => SCOPES[name].join(",") === delivered);
  if (!scope) throw new Error(`${TOOLING_MANIFEST_FILE} delivers ${delivered || "no phases"}, which is not a known delivery scope`);
  return scope;
}

/**
 * Plans an upgrade from the installed manifest, for the sources in the group config, or for both when a SourceRepository is added (B4, B37). Only paths in the new file list, or tooling paths in the manifest, are ever touched.
 * A file is replaced when the new content differs from the file on disk or from the hash recorded at install.
 * A recorded file in replace or remove that exists on disk with a hash other than the recorded one is locally edited (B64).
 * A shipped path that the manifest does not record is looked at on disk: a file there with other content is the group's own, and goes in replace and groupFiles, not in add (B64).
 * A recorded path that is no longer shipped is removed only when it is a tooling path; any other goes in notOwned and its file is never touched (B37).
 * @param {{toolingRoot: string, target: string, scope?: "first-slice"|"first-release"|"full", addition?: RepositoryAddition, division?: DivisionAddition, confluence?: ConfluenceAddition}} input Tooling source, the group checkout, an optional new scope (default: the installed scope), only when the operator asks for it, the SourceRepository to add, and, only when the operator asks for it, the division evidence or the Confluence export to add.
 * @returns {UpgradePlan} The plan, each list sorted.
 * An upgrade that ships READER_NOTE_FILE adds it to ignorePaths in ontology.config.json when it is not listed, and never adds content/**: a group that removed that entry keeps its choice.
 * @throws {Error} "not bootstrapped: import/tooling.json is missing" when there is no manifest; an unknown scope; a scope that would stop delivering a phase; a group config that does not say which sources the group uses; addRepositorySource's, addDivisionSource's or addConfluenceSource's refusal, where several sources are added in the order Confluence, repository, division, each to the config the one before left; or "ontology.config.json is not JSON: <reason>".
 */
export function planUpgrade({ toolingRoot, target, scope, addition, division, confluence }) {
  const manifest = readInstalled(target);
  const current = installedScope(manifest);
  const next = scope ?? current;
  if (!SCOPES[next]) throw new Error(`unknown delivery scope ${JSON.stringify(next)}; expected one of ${Object.keys(SCOPES).join(", ")}`);
  const dropped = SCOPES[current].filter((phase) => !SCOPES[next].includes(phase));
  if (dropped.length) throw new Error(`an upgrade cannot narrow the delivery scope: ${next} would stop delivering ${dropped.join(", ")}`);

  let source = installedSource(target), configText = null, adds = null;
  for (const [name, value, add] of [["confluence", confluence, addConfluenceSource], ["repository", addition, addRepositorySource], ["division", division, addDivisionSource]]) {
    if (value === undefined) continue;
    const added = add({ configText: configText ?? readFileSync(join(target, GROUP_CONFIG_FILE), "utf8"), addition: value });
    if (added.refused) throw new Error(`${adds ? `with ${ADDED[adds]} added, ` : ""}${added.refused}`);
    ({ configText } = added);
    source = JSON.parse(configText).exportSource;
    // One name is enough: a group has a source already and never holds more than two, so a second addition is always refused above (B3).
    adds = name;
  }
  const shipped = listToolingFiles(toolingRoot, SCOPES[next], source);
  const recorded = manifest.files ?? {};
  const add = [], replace = [], groupFiles = [];
  for (const file of shipped) {
    const fresh = sha256(readFileSync(join(toolingRoot, toolingSource(file))));
    const onDisk = hashOf(join(target, file));
    if (!Object.hasOwn(recorded, file)) {
      // The tooling never installed this file, so one that is there with other content is the group's.
      const theirs = onDisk !== null && onDisk !== fresh;
      if (theirs) groupFiles.push(file);
      (theirs ? replace : add).push(file);
      continue;
    }
    if (fresh !== onDisk || fresh !== recorded[file]) replace.push(file);
  }
  const unshipped = Object.keys(recorded).filter((file) => !shipped.includes(file)).sort();
  const remove = unshipped.filter(isToolingPath), notOwned = unshipped.filter((file) => !isToolingPath(file));
  const locallyEdited = [...replace.filter((file) => Object.hasOwn(recorded, file)), ...remove].filter((file) => {
    const onDisk = hashOf(join(target, file));
    return onDisk !== null && onDisk !== recorded[file];
  }).sort();
  const kitPath = join(target, KIT_CONFIG_FILE);
  const ignore = shipped.includes(READER_NOTE_FILE) && existsSync(kitPath)
    ? missingIgnoredPaths(readKitConfig(kitPath), [READER_NOTE_FILE]) : [];
  return { scope: next, add, replace, remove, locallyEdited, groupFiles, notOwned, configText, ignore, adds };
}

/** The plan's heading for groupFiles. */
const GROUP_FILES_HEADING = "Files of the group's own that will be replaced, because the tooling now ships these paths:";
/** The plan's heading for notOwned. */
const NOT_OWNED_HEADING = `Listed in ${TOOLING_MANIFEST_FILE} but not tooling files, so left as they are and taken off the list:`;

/**
 * Renders an upgrade plan. Locally edited files come first, under "Locally edited tooling files that will be replaced:" (B64), then the group's own files that will be replaced, under GROUP_FILES_HEADING,
 * then the Add:, Replace: and Remove: lists that are not empty, each with "- path" lines, then the paths in notOwned under NOT_OWNED_HEADING, written so that none can break its line, then "Change the settings:" with a line for the group config when a SourceRepository is added and a line for ontology.config.json when ignore is not empty.
 * @param {UpgradePlan} plan The plan.
 * @returns {string} Lines of text, ending with a newline; "No tooling file changes." when nothing changes.
 */
export function formatUpgradePlan(plan) {
  const sections = [
    ["Locally edited tooling files that will be replaced:", plan.locallyEdited], [GROUP_FILES_HEADING, plan.groupFiles ?? []],
    ["Add:", plan.add], ["Replace:", plan.replace], ["Remove:", plan.remove], [NOT_OWNED_HEADING, (plan.notOwned ?? []).map(displayField)],
  ].filter(([, files]) => files.length).map(([heading, files]) => [heading, ...files.map((file) => `- ${file}`)].join("\n"));
  const settings = [
    ...(plan.configText ? [`- ${GROUP_CONFIG_FILE}: ${plan.adds === "division" ? "adds division evidence, and exportSource becomes confluence-and-division" : plan.adds === "confluence" ? "adds a Confluence export, and exportSource becomes confluence-and-division" : "adds the source repository, and exportSource becomes both"}`] : []),
    ...((plan.ignore ?? []).length ? [`- ${KIT_CONFIG_FILE}: adds ${plan.ignore.join(", ")} to ignorePaths`] : []),
  ];
  if (settings.length) sections.push(["Change the settings:", ...settings].join("\n"));
  return `${sections.join("\n") || "No tooling file changes."}\n`;
}

/**
 * Runs the upgrade command's plan-then-apply sequence with injectable output, for tests.
 * The plan is written in a single stdout.write call before any file is changed.
 * @param {{toolingRoot: string, target: string, scope?: string, addition?: RepositoryAddition, division?: DivisionAddition, confluence?: ConfluenceAddition, toolingVersion: string, dryRun: boolean, stdout: {write(t: string): unknown}}} input Context.
 * @returns {UpgradePlan} The plan that was printed (and applied unless dryRun).
 */
export function runUpgrade({ toolingRoot, target, scope, addition, division, confluence, toolingVersion, dryRun, stdout }) {
  const plan = planUpgrade({ toolingRoot, target, addition, division, confluence, ...(scope ? { scope } : {}) });
  stdout.write(formatUpgradePlan(plan));
  if (!dryRun && (plan.configText || (plan.ignore ?? []).length || plan.add.length + plan.replace.length + plan.remove.length + plan.notOwned.length > 0)) applyUpgrade({ plan, toolingRoot, target, toolingVersion });
  return plan;
}

/**
 * Applies a plan: copies added and replaced files, deletes removed ones, and rewrites import/tooling.json with the new version, scope and hashes, without the paths in notOwned. The group config is written only when the plan adds a SourceRepository, and ontology.config.json only when the plan's ignore is not empty, to append it to ignorePaths. Nothing else is written.
 * @param {{plan: UpgradePlan, toolingRoot: string, target: string, toolingVersion: string}} input The plan, paths and the new version.
 * @returns {void}
 * @throws {Error} "<path> is not a tooling path, so the upgrade does not delete it", before anything is written, when the plan would remove such a path.
 */
export function applyUpgrade({ plan, toolingRoot, target, toolingVersion }) {
  const manifest = readInstalled(target);
  const foreign = plan.remove.find((file) => !isToolingPath(file));
  if (foreign !== undefined) throw new Error(`${displayField(String(foreign))} is not a tooling path, so the upgrade does not delete it`);
  for (const file of [...plan.add, ...plan.replace]) {
    mkdirSync(dirname(join(target, file)), { recursive: true });
    copyFileSync(join(toolingRoot, toolingSource(file)), join(target, file));
  }
  for (const file of plan.remove) rmSync(join(target, file), { force: true });
  const files = {};
  const dropped = new Set([...plan.remove, ...(plan.notOwned ?? [])]);
  const kept = Object.keys(manifest.files ?? {}).filter((file) => !dropped.has(file));
  for (const file of [...new Set([...kept, ...plan.add, ...plan.replace])].sort()) files[file] = sha256(readFileSync(join(target, file)));
  writeFileSync(join(target, TOOLING_MANIFEST_FILE), canonicalJson(buildToolingManifest({ scope: plan.scope, toolingVersion, node: NODE_LINE, files, acceptance: manifest.acceptance === true })));
  if (plan.configText) writeFileSync(join(target, GROUP_CONFIG_FILE), plan.configText);
  if ((plan.ignore ?? []).length) {
    const kitPath = join(target, KIT_CONFIG_FILE);
    const kit = readKitConfig(kitPath);
    kit.ignorePaths = [...(kit.ignorePaths ?? []), ...plan.ignore];
    writeFileSync(kitPath, `${JSON.stringify(kit, null, 2)}\n`);
  }
}
