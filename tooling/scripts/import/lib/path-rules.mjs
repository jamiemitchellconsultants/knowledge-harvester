/**
 * Whether a pattern matches a path, case-sensitively. "*" and "?" stay inside a folder, "**" crosses folders, a "**" followed by "/" also matches no folder, and a trailing "/" means everything below that folder.
 * @param {string} pattern The pattern.
 * @param {string} path A path with "/" separators.
 * @returns {boolean} True on a match.
 */
export function matchesPattern(pattern, path) {
  if (pattern.endsWith("/")) pattern += "**";
  let expression = "^";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*" && pattern[i + 1] === "*") {
      i++;
      if (pattern[i + 1] === "/") {
        expression += "(?:.*/)?";
        i++;
      } else expression += ".*";
    } else if (c === "*") expression += "[^/]*";
    else if (c === "?") expression += "[^/]";
    else expression += c.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  }
  return new RegExp(expression + "$", "su").test(path);
}

/**
 * What the rules say about a path (B59). An exclusion wins over any inclusion, and the first matching exclusion gives the reason. Otherwise every matching include rule adds its reviewed mark, and the first that names an encoding gives it.
 * @param {import("./group-config.mjs").PathRule[]} rules The rules.
 * @param {string} path The path.
 * @returns {{matched: false} | {matched: true, excluded: string} | {matched: true, excluded: null, reviewed: boolean, encoding: string|null}} The result.
 */
export function applyRules(rules, path) {
  let matched = false, reviewed = false, encoding = null;
  for (const rule of rules) {
    if (!matchesPattern(rule.include ?? rule.exclude, path)) continue;
    if ("exclude" in rule) return { matched: true, excluded: rule.reason };
    matched = true;
    reviewed ||= rule.reviewed === true;
    encoding ??= rule.encoding ?? null;
  }
  return matched ? { matched, excluded: null, reviewed, encoding } : { matched };
}

/**
 * The rules that match no path at all (B14).
 * @param {import("./group-config.mjs").PathRule[]} rules The rules.
 * @param {string[]} paths Every path at the commit.
 * @returns {string[]} 'include "<pattern>"' or 'exclude "<pattern>"' for each, in rule order.
 */
export function rulesWithoutMatch(rules, paths) {
  return rules.filter((rule) => !paths.some((path) => matchesPattern(rule.include ?? rule.exclude, path)))
    .map((rule) => "include" in rule ? 'include "' + rule.include + '"' : 'exclude "' + rule.exclude + '"');
}

/**
 * The top-level area of a path: its first folder, or "." for a file in the root (B53).
 * @param {string} path The path.
 * @returns {string} The area.
 */
export function areaOf(path) {
  return path.includes("/") ? path.slice(0, path.indexOf("/")) : ".";
}
