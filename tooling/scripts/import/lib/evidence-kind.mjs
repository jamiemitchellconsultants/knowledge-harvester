const CONFIGURATION_NAMES = new Set(["dockerfile", "makefile", "cmakelists.txt", "jenkinsfile", "vagrantfile", "procfile", "gemfile", "pipfile", "package.json", "requirements.txt", "go.mod", "cargo.toml", "pom.xml", "build.xml", "app.config", "web.config"]);
const CONFIGURATION_EXTENSIONS = new Set([".tf", ".tfvars", ".hcl", ".yml", ".yaml", ".toml", ".ini", ".cfg", ".conf", ".config", ".properties", ".gradle", ".csproj", ".vbproj", ".fsproj", ".vcxproj", ".vcproj", ".sln", ".dsp", ".dsw", ".mk", ".mak", ".sql", ".ddl", ".jcl"]);

/** The EvidenceKind values, best first. */
export const EVIDENCE_KINDS = ["reviewed-architecture", "declared-configuration", "code"];
/**
 * Whether a path is an architecture decision record: a .md file whose name starts with digits, directly in a folder named adr, adrs or decisions (any case).
 * @param {string} path The path.
 * @returns {boolean} True when it is.
 */
export function isDecisionRecord(path) {
  return /(?:^|\/)(?:adrs?|decisions)\/\d+[^/]*\.md$/i.test(path);
}

/**
 * A decision record's status in lower case: from a status field in its front matter, else a "Status: <word>" line, else the first word under a "Status" heading; "unknown" when there is none. Bold or italic marks around either word are ignored.
 * @param {string} text The file.
 * @returns {string} Such as "accepted", "proposed", "superseded" or "unknown".
 */
export function decisionStatusOf(text) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  const status = (front && /^status:[ \t]*["']?(\w+)/im.exec(front[1]))
    ?? /^[ \t]*(?:[-*+][ \t]+)?[*_]{0,3}status[*_]{0,3}:[*_]{0,3}[ \t]*[*_]{0,3}([a-z\d]\w*)/im.exec(text)
    ?? /^#{1,6}[ \t]+[*_]{0,3}status[*_]{0,3}[ \t]*\r?\n\s*[*_]{0,3}([a-z\d]\w*)/im.exec(text);
  return status ? status[1].replace(/_+$/, "").toLowerCase() : "unknown";
}

/**
 * A path's EvidenceKind (B18).
 * - reviewed-architecture: marked reviewed by a rule; or named 03-architecture.md under a docs/features/ folder; or an accepted decision record. The mark does not lift a decision record that states any other status.
 * - declared-configuration: a name or extension in CONFIGURATION_NAMES or CONFIGURATION_EXTENSIONS, or a file under .github/workflows/.
 * - code: everything else, including prose that nobody is known to have reviewed and decision records that are not accepted or state no status.
 * @param {{path: string, reviewed: boolean, decisionStatus: string|null}} input The path, its reviewed mark and its decision status.
 * @returns {string} An EvidenceKind.
 */
export function evidenceKindOf({ path, reviewed, decisionStatus }) {
  if (isDecisionRecord(path)) {
    return decisionStatus === "accepted" || (reviewed && decisionStatus === "unknown") ? "reviewed-architecture" : "code";
  }
  if (reviewed || /(?:^|\/)docs\/features\/(?:.*\/)?03-architecture\.md$/.test(path)) return "reviewed-architecture";
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (CONFIGURATION_NAMES.has(name) || CONFIGURATION_EXTENSIONS.has(name.slice(name.lastIndexOf(".")))
      || path.startsWith(".github/workflows/")) return "declared-configuration";
  return "code";
}

/**
 * The best of several kinds.
 * @param {string[]} kinds At least one EvidenceKind.
 * @returns {string} The best.
 */
export function bestKind(kinds) {
  return EVIDENCE_KINDS.find((kind) => kinds.includes(kind));
}
