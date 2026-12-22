// The group config (C2): the ImportGroup's facts in confluence-import.json.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "./canonical-json.mjs";
import { displayField } from "./safe-text.mjs";

/** The group config file name at the group repository root. */
export const GROUP_CONFIG_FILE = "confluence-import.json";
/** Default attachment size cap in bytes (10 MiB). */
export const DEFAULT_MAX_ATTACHMENT_BYTES = 10485760;
/** Highest attachment size cap bootstrap and the loader accept (50 MiB). */
export const MAX_ATTACHMENT_BYTES_CEILING = 52428800;

/**
 * Whether a Confluence site address is on this machine: http or https on localhost, a 127.0.0.0/8 address or [::1].
 * Only such a site may be read without credentials (auth "none"), so a real Confluence Cloud site never is.
 * @param {string} site The site address, such as "http://127.0.0.1:8090".
 * @returns {boolean} True for a loopback site; false for anything else, including text that is not a URL.
 */
export function isLoopbackSite(site) {
  let url;
  try {
    url = new URL(site);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname;
  return host === "localhost" || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

/**
 * @typedef {{include: string, reviewed?: true, encoding?: string} | {exclude: string, reason: string}} PathRule
 * One path rule. include and exclude are patterns: "*" and "?" stay inside a folder, "**" crosses folders, and a trailing "/" means everything below.
 */
/**
 * @typedef {{url: string, revision: string, paths: PathRule[]}} RepositorySettings
 * The group config's repository section. revision is a branch, tag or commit; its default is "HEAD".
 */

/**
 * @typedef {object} DivisionEvidenceSettings The group config's divisionEvidence section; with commit and committedAt it is the DivisionPin.
 * @property {string} repository The DivisionOntology repository as "owner/name", or "" when not set.
 * @property {string} sourceId The source's id in the projection, "owner/name", or "" when not set.
 * @property {string} commit The full division commit of the last approved export, or "" before the first.
 * @property {string} committedAt That commit's date as ISO 8601 with offset, or "" before the first.
 */

/**
 * @typedef {object} GroupConfig
 * @property {"confluence"|"repository"|"both"|"division"|"confluence-and-division"} exportSource The ExportSource, default "confluence".
 * @property {string} investigationReference The manual investigation record, or "".
 * @property {RepositorySettings|null} repository The repository settings, or null.
 * @property {{name: string, slug: string}} group Display name and slug.
 * @property {string} ownerTeam GitHub team as "org/team-slug".
 * @property {string} signOffReference The external controller's sign-off identifier, or "".
 * @property {string} modelApprovalReference The model approval decision identifier, or "".
 * @property {string} frozenAt ISO timestamp the owner team recorded for the freeze, or "".
 * @property {string} namespace The group's ontology namespace IRI, or "".
 * @property {{site: string, cloudId: string, auth: "scoped"|"basic"|"none", syntheticTestSite: boolean, selection: {spaces: string[], rootPageIds: string[], cql: string}, include: {blogPosts: boolean, comments: boolean}, expectedPageCount: number|null, maxAttachmentBytes: number, runner: string}|null} confluence Export settings, or null without a Confluence source.
 * @property {string[]} divisions Target division repositories as "owner/repo"; the first is primary. In local mode each is a path to a local checkout instead, relative to the group repository root or absolute.
 * @property {boolean} localMode True when the group runs Export and Vocabulary without GitHub (default false); chosen only by "localMode": true in the file, never as a fallback.
 * @property {DivisionEvidenceSettings|null} divisionEvidence The divisionEvidence section, or null for a group that is not division-derived.
 * @property {unknown} graph The group's GraphPlan as written ("planned", "skipped", absent or invalid); validated by the gate, not here.
 */

/** Raised when a group config cannot be used. */
export class ConfigError extends Error {
  /** @param {string[]} problems Each problem as one sentence. */
  constructor(problems) {
    super(problems.join(" "));
    this.name = "ConfigError";
    this.problems = problems;
  }
}

/**
 * A trimmed string, or "" for anything that is not a string.
 * @param {unknown} value The value.
 * @returns {string} The string.
 */
function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * What is wrong with the shape of one path rule. A missing reason is not a problem of shape: missingRepositoryPreconditions names it.
 * @param {unknown} rule The rule as written.
 * @param {string} label The rule's place, such as "repository.paths[0]", which starts each problem.
 * @returns {string[]} Each problem as one sentence; empty for a PathRule.
 */
export function pathRuleProblems(rule, label) {
  if (!rule || typeof rule !== "object" || ("include" in rule) === ("exclude" in rule)) return [`${label} needs either include or exclude.`];
  const include = "include" in rule;
  const allowed = include ? ["include", "reviewed", "encoding"] : ["exclude", "reason"];
  const problems = Object.keys(rule).filter((key) => !allowed.includes(key)).map((key) => `${label} has an unknown field ${key}.`);
  if (!text(include ? rule.include : rule.exclude)) problems.push(`${label} needs a pattern.`);
  if (!include) return problems;
  if ("reviewed" in rule && rule.reviewed !== true) problems.push(`${label}: reviewed must be true.`);
  if ("encoding" in rule && typeof rule.encoding !== "string") problems.push(`${label}: encoding must be text.`);
  return problems;
}

function parseRepository(repository, problems) {
  const { url, revision, paths = [] } = repository;
  if (!Array.isArray(paths)) {
    problems.push("repository.paths must be a list.");
    return null;
  }
  problems.push(...paths.flatMap((rule, i) => pathRuleProblems(rule, `repository.paths[${i}]`)));
  const rules = paths.map((rule) => {
    if (rule && typeof rule === "object" && "exclude" in rule) return { exclude: text(rule.exclude), reason: text(rule.reason) };
    return { ...rule, include: text(rule?.include) };
  });
  return { url: text(url), revision: text(revision) || "HEAD", paths: rules };
}

/**
 * Parses and validates group config text, applying defaults.
 * Defaults: auth "scoped", syntheticTestSite false, localMode false, include both false, expectedPageCount null, maxAttachmentBytes DEFAULT_MAX_ATTACHMENT_BYTES, runner "ubuntu-latest", divisions [], empty strings for references, frozenAt and namespace, empty selection lists and cql "".
 * @param {string} source The file contents.
 * @returns {GroupConfig} The config with defaults applied.
 * @throws {ConfigError} When the JSON, exportSource or repository rules are invalid, group.slug or ownerTeam is missing, auth is not scoped, basic or none, auth is basic without syntheticTestSite true (basic auth is only for the dedicated synthetic test site; a real group uses a scoped service-account token), auth is none for a site that is not on loopback (see isLoopbackSite), localMode is present and not a boolean, a required confluence.site is missing, cloudId is missing for scoped auth, or maxAttachmentBytes is not a positive integer up to MAX_ATTACHMENT_BYTES_CEILING.
 */
export function parseGroupConfig(source) {
  let raw;
  try {
    raw = JSON.parse(source);
  } catch (error) {
    throw new ConfigError([`${GROUP_CONFIG_FILE} is not valid JSON: ${error.message}`]);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigError([`${GROUP_CONFIG_FILE} must hold a JSON object.`]);
  }
  const problems = [];
  const group = raw.group ?? {};
  const confluence = raw.confluence ?? {};
  const selection = confluence.selection ?? {};
  const include = confluence.include ?? {};

  if (!text(group.slug)) problems.push("group.slug is required.");
  if (!text(raw.ownerTeam)) problems.push("ownerTeam is required, as \"org/team-slug\".");
  if ("localMode" in raw && typeof raw.localMode !== "boolean") problems.push(`localMode must be true or false (got ${JSON.stringify(raw.localMode)}).`);
  const exportSource = raw.exportSource ?? "confluence";
  if (!ALL_SOURCES.includes(exportSource)) problems.push('exportSource must be "confluence", "repository" or "both", or "division" or "confluence-and-division".');
  const divisionDerived = DIVISION_SOURCES.includes(exportSource);
  if (divisionDerived && raw.repository != null) {
    problems.push("repository: a group with division evidence has no source repository; division evidence for this system goes in a new group of its own.");
  }
  if (exportSource === "division" && raw.confluence != null) problems.push("confluence: the division ExportSource has no Confluence source; use confluence-and-division.");
  const repository = !divisionDerived && (raw.repository != null || exportSource !== "confluence") ? parseRepository(raw.repository ?? {}, problems) : null;
  const hasConfluence = exportSource !== "division" && (raw.confluence != null || exportSource !== "repository");
  const divisionEvidence = parseDivisionEvidence(raw.divisionEvidence, exportSource, problems);
  const auth = confluence.auth ?? "scoped";
  const syntheticTestSite = confluence.syntheticTestSite === true;
  const maxAttachmentBytes = confluence.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
  if (hasConfluence) {
    if (auth !== "scoped" && auth !== "basic" && auth !== "none") {
      problems.push(`confluence.auth must be "scoped", "basic" or "none" (got ${JSON.stringify(auth)}).`);
    } else if (auth === "basic" && !syntheticTestSite) {
      problems.push("confluence.auth: basic auth is only for the dedicated synthetic test site (set confluence.syntheticTestSite to true there); a real group uses a scoped service-account token.");
    } else if (auth === "none" && text(confluence.site) && !isLoopbackSite(text(confluence.site))) {
      problems.push(`confluence.auth: "none" is only for a site on this machine (localhost, 127.0.0.1 or [::1]); ${JSON.stringify(text(confluence.site))} is not.`);
    }
    if (!text(confluence.site)) problems.push("confluence.site is required.");
    if (auth === "scoped" && !text(confluence.cloudId)) problems.push("confluence.cloudId is required for scoped-token auth.");
    if (!Number.isInteger(maxAttachmentBytes) || maxAttachmentBytes <= 0 || maxAttachmentBytes > MAX_ATTACHMENT_BYTES_CEILING) {
      problems.push(`confluence.maxAttachmentBytes must be a positive integer no larger than ${MAX_ATTACHMENT_BYTES_CEILING} (got ${JSON.stringify(maxAttachmentBytes)}).`);
    }
  }
  if (problems.length) throw new ConfigError(problems);

  return {
    ...raw,
    group: { name: text(group.name), slug: text(group.slug) },
    ownerTeam: text(raw.ownerTeam),
    signOffReference: text(raw.signOffReference),
    modelApprovalReference: text(raw.modelApprovalReference),
    frozenAt: text(raw.frozenAt),
    namespace: text(raw.namespace),
    localMode: raw.localMode === true,
    exportSource,
    investigationReference: text(raw.investigationReference),
    repository,
    confluence: !hasConfluence ? null : {
      ...confluence,
      site: text(confluence.site),
      cloudId: text(confluence.cloudId),
      auth,
      syntheticTestSite,
      selection: {
        spaces: Array.isArray(selection.spaces) ? selection.spaces : [],
        rootPageIds: Array.isArray(selection.rootPageIds) ? selection.rootPageIds.map(String) : [],
        cql: text(selection.cql),
      },
      include: { blogPosts: include.blogPosts === true, comments: include.comments === true },
      expectedPageCount: confluence.expectedPageCount ?? null,
      maxAttachmentBytes,
      runner: text(confluence.runner) || "ubuntu-latest",
    },
    divisions: Array.isArray(raw.divisions) ? raw.divisions : [],
    divisionEvidence,
  };
}

/**
 * Reads and parses GROUP_CONFIG_FILE from a directory.
 * @param {string} cwd The group repository root.
 * @returns {GroupConfig} The parsed config.
 * @throws {ConfigError} When the file is missing or invalid.
 */
export function loadGroupConfig(cwd) {
  const path = join(cwd, GROUP_CONFIG_FILE);
  if (!existsSync(path)) throw new ConfigError([`${GROUP_CONFIG_FILE} is missing from the repository root.`]);
  return parseGroupConfig(readFileSync(path, "utf8"));
}

/**
 * Names the export preconditions that are empty, in the order signOffReference, frozenAt (B7).
 * @param {GroupConfig} config The config.
 * @returns {string[]} Missing field names; empty when the export may start.
 */
export function missingExportPreconditions(config) {
  return ["signOffReference", "frozenAt"].filter((field) => !text(config[field]));
}

/**
 * Names the extraction preconditions held in the config that are empty: modelApprovalReference (B19, B26).
 * @param {GroupConfig} config The config.
 * @returns {string[]} Missing field names.
 */
export function missingExtractionPreconditions(config) {
  return text(config.modelApprovalReference) ? [] : ["modelApprovalReference"];
}

/**
 * The canonical text of the parts fixed after Export: confluence.selection and confluence.include (B11).
 * @param {GroupConfig} config The config.
 * @returns {string} Canonical JSON of {selection, include} or null.
 */
export function selectionKey(config) {
  if (!config.confluence) return canonicalJson(null);
  return canonicalJson({ selection: config.confluence.selection, include: config.confluence.include });
}

/** The ExportSource values. */
export const EXPORT_SOURCES = ["confluence", "repository", "both"];

/** The ExportSource values that read a DivisionOntology repository's usage projection (ADR 0016). EXPORT_SOURCES keeps its three values. */
export const DIVISION_SOURCES = ["division", "confluence-and-division"];
const ALL_SOURCES = [...EXPORT_SOURCES, ...DIVISION_SOURCES];
const OWNER_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const FULL_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const DATE_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;
const PIN_FIELDS = ["repository", "sourceId", "commit", "committedAt"];

/**
 * Whether a group's extract is division-derived (ADR 0019): its ExportSource is division or confluence-and-division. Nothing else marks it.
 * @param {{exportSource?: string}|null} config The config, or null.
 * @returns {boolean} True for a division-derived group.
 */
export function isDivisionDerived(config) {
  return DIVISION_SOURCES.includes(config?.exportSource);
}

/**
 * The sources a config's exportSource names, in the order confluence, repository, division.
 * @param {{exportSource?: string}} config The config.
 * @returns {("confluence"|"repository"|"division")[]} One or two sources.
 */
export function sourcesOf(config) {
  const exportSource = config.exportSource ?? "confluence";
  if (exportSource === "both") return ["confluence", "repository"];
  if (exportSource === "confluence-and-division") return ["confluence", "division"];
  return [exportSource];
}

/** The divisionEvidence section, with each field "" when absent; null for a group that is not division-derived. */
function parseDivisionEvidence(raw, exportSource, problems) {
  if (!DIVISION_SOURCES.includes(exportSource)) {
    if (raw != null) problems.push("divisionEvidence: only the ExportSource values division and confluence-and-division have it.");
    return null;
  }
  const section = raw ?? {};
  if (typeof section !== "object" || Array.isArray(section)) {
    problems.push("divisionEvidence must be an object.");
    return null;
  }
  for (const key of Object.keys(section)) if (!PIN_FIELDS.includes(key)) problems.push(`divisionEvidence has an unknown field ${displayField(key)}.`);
  const value = Object.fromEntries(PIN_FIELDS.map((field) => [field, section[field] ?? ""]));
  for (const field of PIN_FIELDS) if (typeof value[field] !== "string") problems.push(`divisionEvidence.${field} must be text.`);
  if (typeof value.commit === "string" && value.commit && !FULL_COMMIT.test(value.commit)) problems.push("divisionEvidence.commit must be empty or a full commit.");
  if (typeof value.committedAt === "string" && value.committedAt && !DATE_TIME.test(value.committedAt)) {
    problems.push("divisionEvidence.committedAt must be empty or a date and time with its offset.");
  }
  return Object.fromEntries(PIN_FIELDS.map((field) => [field, typeof value[field] === "string" ? value[field].trim() : ""]));
}

/**
 * Names what stops a division export before anything is read (B54), in this order: exportSource, divisionEvidence.repository, divisionEvidence.sourceId. An empty signOffReference does not stop it (see divisionWarnings).
 * A group that is not division-derived gives only the exportSource line. A repository or source id that is not "owner/name" is named with ": it must be owner/name"; in local mode the repository may be a path.
 * @param {GroupConfig} config The config.
 * @returns {string[]} Field names, each alone or followed by ": " and what is wrong; empty when the export may start.
 */
export function missingDivisionPreconditions(config) {
  if (!isDivisionDerived(config)) return [`exportSource: it is ${config.exportSource ?? "confluence"}, so this group has no division evidence to export`];
  const missing = [];
  const { repository = "", sourceId = "" } = config.divisionEvidence ?? {};
  for (const [field, value] of [["repository", repository], ["sourceId", sourceId]]) {
    if (!value) missing.push(`divisionEvidence.${field}`);
    else if (!OWNER_NAME.test(value) && !(field === "repository" && config.localMode)) missing.push(`divisionEvidence.${field}: it must be owner/name`);
  }
  return missing;
}

/** The warning for a group with no signOffReference (B54). */
export const NO_SIGN_OFF = "No sign-off reference is recorded in signOffReference; the reviewers record their approval of publishing to the group's readers in their review.";

/**
 * The settings warnings a division export carries into its stage report and the Export pull request's Warnings section (B54).
 * @param {GroupConfig} config The config.
 * @returns {string[]} [NO_SIGN_OFF] when signOffReference is empty; otherwise empty.
 */
export function divisionWarnings(config) {
  return text(config.signOffReference) ? [] : [NO_SIGN_OFF];
}

/**
 * The canonical text of the DivisionPin (B56): exactly {repository, sourceId, commit, committedAt}.
 * @param {GroupConfig} config The config.
 * @returns {string} Canonical JSON, or canonicalJson(null) when the group has no divisionEvidence section.
 */
export function divisionPinKey(config) {
  if (!config.divisionEvidence) return canonicalJson(null);
  const { repository, sourceId, commit, committedAt } = config.divisionEvidence;
  return canonicalJson({ repository, sourceId, commit, committedAt });
}


/**
 * Whether an address holds a credential: HTTP or scheme-less user information, a password in any other address, or a query string. It never throws, and its caller must not print the address.
 * @param {string} url A Git address or a local path.
 * @returns {boolean} True when it must be refused (B26).
 */
export function addressHoldsCredential(url) {
  if (typeof url !== "string") return false;
  const raw = url.trim();
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(raw)) {
    // URL treats a leading user name followed by a colon as an opaque scheme.
    // In SCP syntax the user precedes the host and the colon starts the path.
    const [authority] = raw.replace(/^\/\//, "").split(/[/\\]/, 1);
    const scp = !raw.startsWith("//") && /^[^:@]+@(?:\[[^\]]+\]|[^:@]+):/.test(authority);
    return raw.includes("?") || (authority.includes("@") && !scp);
  }
  try {
    const address = new URL(raw);
    if (/^[a-z]:$/.test(address.protocol)) return false;
    const http = address.protocol === "http:" || address.protocol === "https:";
    return Boolean(address.search || address.password || (http && address.username));
  } catch {
    // A malformed URL can still expose user information or a query.
    return /[@?]/.test(raw);
  }
}

/**
 * Names what stops a repository export before anything is read (B5, B58, B59), in this order: exportSource, signOffReference, modelApprovalReference, investigationReference, repository.url, repository.paths, then one line for each rule without a reason.
 * frozenAt is never named. An address with a credential gives "repository.url holds a credential; remove it" and nothing else about the address.
 * @param {GroupConfig} config The config.
 * @returns {string[]} Field names, each alone or followed by ": " and what is wrong; empty when the export may start.
 */
export function missingRepositoryPreconditions(config) {
  const missing = [];
  if (!sourcesOf(config).includes("repository")) missing.push("exportSource: it is confluence, so this group has no SourceRepository to export");
  for (const field of ["signOffReference", "modelApprovalReference", "investigationReference"]) {
    if (!text(config[field])) missing.push(field);
  }
  const { url, paths = [] } = config.repository ?? {};
  if (!url) missing.push("repository.url");
  else if (addressHoldsCredential(url)) missing.push("repository.url holds a credential; remove it");
  if (!paths.length) missing.push("repository.paths");
  paths.forEach((rule, i) => {
    if (rule.exclude && !rule.reason) missing.push(`repository.paths[${i}]: the exclusion ${rule.exclude} needs a reason`);
  });
  return missing;
}

/**
 * The canonical text of the repository settings that only a repository Export pull request may change (B38): exactly {url, revision, paths}.
 * @param {GroupConfig} config The config.
 * @returns {string} Canonical JSON, or "null\n" when the group has no repository section.
 */
export function repositoryKey(config) {
  if (!config.repository) return canonicalJson(null);
  const { url, revision, paths } = config.repository;
  return canonicalJson({ url, revision, paths });
}
