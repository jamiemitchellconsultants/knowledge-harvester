// The last scans for suspected secrets before text is published, and again in the gate (B28, Q2, ADR 0010).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { scanText } from "./content-scanner.mjs";
import { WITHHELD_NOTICE } from "./extract-page.mjs";
import { displayField } from "./safe-text.mjs";

function* strings(value) {
  if (typeof value === "string") yield value;
  else if (value && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      yield key;
      yield* strings(inner);
    }
  }
}

/**
 * A copy of a value with every text that is suspected of holding a secret replaced by WITHHELD_NOTICE, so that it can be shown (B28, B69).
 * @param {any} value A JSON value.
 * @returns {any} The copy.
 */
export function withoutSecrets(value) {
  if (typeof value === "string") return scanText(value).length ? WITHHELD_NOTICE : value;
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, withoutSecrets(inner)]));
}

// What the file says once its own escapes are read: in JSON a quotation mark, and on a page a percent sign in a name.
function plainTexts(path, text) {
  if (path.endsWith(".json")) {
    try {
      return [...strings(JSON.parse(text))];
    } catch {
      return [];
    }
  }
  return [text.replace(/(?:%[0-9a-f]{2})+/g, (escapes) => Buffer.from(escapes.replaceAll("%", ""), "hex").toString())];
}

/**
 * The suspected secrets in files that are to be published, or were.
 * @param {Map<string, string>} files Path to text.
 * @returns {{path: string, rule: string}[]} One entry for each file and rule that matches, in the order of the files. A value is never returned.
 */
export function suspectedSecrets(files) {
  return [...files].flatMap(([path, text]) => {
    const rules = new Set([path, text, ...plainTexts(path, text)].flatMap(scanText));
    return [...rules].sort().map((rule) => ({ path, rule }));
  });
}

/**
 * Why input to an extraction session cannot be recorded, or null (B28): words about a source repository may repeat a secret that it holds.
 * @param {unknown} value The input, as JSON holds it.
 * @param {string} where What to call it, such as "the file".
 * @returns {string|null} The reason, which never repeats the value.
 */
export function secretInInput(value, where) {
  const [found] = suspectedSecrets(new Map([["input.json", JSON.stringify(value)]]));
  return found ? `a secret is suspected (${found.rule}) in ${where}, so nothing was saved. Take the value out and try again` : null;
}

/**
 * The suspected secrets that a change adds: those that the same file did not already hold.
 * @param {Map<string, string>} files Path to text, as it would be published.
 * @param {Map<string, string>} before Path to text, as it is published now.
 * @returns {{path: string, rule: string}[]} As suspectedSecrets returns them.
 */
export function addedSecrets(files, before) {
  const held = new Set(suspectedSecrets(before).map(({ path, rule }) => JSON.stringify([path, rule])));
  return suspectedSecrets(files).filter(({ path, rule }) => !held.has(JSON.stringify([path, rule])));
}

/**
 * The suspected secrets that a phase's round would add to what is published (B28, Q2), worded for a report that never holds a value.
 * @param {{cwd: string, git: import("./git.mjs").Git, base: string, paths: string[], body: string}} input The checkout, a wrapper, the revision that is published now, the files that the round writes, and its pull request body.
 * @returns {Promise<string[]>} One line for each file and rule.
 */
export async function secretsToPublish({ cwd, git, base, paths, body }) {
  const files = new Map(paths.map((path) => [path, readFileSync(join(cwd, path), "utf8")]));
  const before = new Map();
  for (const path of paths) before.set(path, (await git.show(base, path)) ?? "");
  return addedSecrets(files.set("the pull request body", body), before).map(({ path, rule }) => `a secret is suspected (${rule}) in ${displayField(path)}`);
}
