// Links from a citation to its lines. Only GitHub's address format is known, so any other host gets text alone.

/** A host, an owner and a repository name, from an https or ssh address or from git's scp form. */
function partsOf(url) {
  const scp = /^(?:[^/:@\s]+@)?([^/:@\s]{2,}):(?!\/\/)([^\\]+)$/.exec(url);
  if (scp) return { host: scp[1], path: scp[2] };
  let address;
  try {
    address = new URL(url);
  } catch {
    return null;
  }
  if (!["https:", "ssh:"].includes(address.protocol)) return null;
  return { host: address.protocol === "ssh:" ? address.hostname : address.host, path: address.pathname };
}

/**
 * The host that a Git address names.
 * @param {string} url The address, in https, ssh or scp form.
 * @returns {string|null} The host in lower case, or null for a local path and for any other form.
 */
export function hostOf(url) {
  return partsOf(url)?.host.toLowerCase() ?? null;
}

/**
 * The web address of a source on GitHub, or null (architecture, Links): for github.com, or for the host the group repository is on.
 * @param {string} url The source's address, in https, ssh or scp form.
 * @param {string} groupHost The group repository's host, such as "github.com".
 * @returns {string|null} "https://<host>/<owner>/<name>", or null for any other host and for a local path.
 */
export function sourceWebUrl(url, groupHost) {
  const parts = partsOf(url);
  const name = parts && /^\/?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(parts.path);
  const host = parts?.host.toLowerCase();
  if (!name || ![groupHost.toLowerCase(), "github.com"].includes(host)) return null;
  return `https://${host}/${name[1]}/${name[2]}`;
}

/**
 * The link to cited lines.
 * @param {{web: string, path: string, commit: string, lines: [number, number]}} input The web address and the citation.
 * @returns {string} "<web>/blob/<commit>/<path>#L<a>-L<b>", with each path segment encoded.
 */
export function lineLink({ web, path, commit, lines }) {
  // A bracket left as it is would end the Markdown link early.
  const segment = (text) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return `${web}/blob/${commit}/${path.split("/").map(segment).join("/")}#L${lines[0]}-L${lines[1]}`;
}
