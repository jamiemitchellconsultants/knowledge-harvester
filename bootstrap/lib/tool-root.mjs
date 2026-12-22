// Where this copy of the tool lives, and which version of it that is.
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createGit } from "../../tooling/scripts/import/lib/git.mjs";

/** The folder that holds bootstrap/ and tooling/, as an absolute path. */
export const TOOL_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** The file a published copy records its release in, relative to the tool root. */
export const RELEASE_FILE = "release.json";

/**
 * A bootstrap command to paste into a shell, with the script's absolute path in double quotes.
 * @param {string} rest The subcommand and its options.
 * @returns {string} For example: node "/a b/bootstrap/confluence-import.mjs" issues --repo acme/pay
 */
export function bootstrapCommand(rest) {
  return `node "${join(TOOL_ROOT, "bootstrap", "confluence-import.mjs")}" ${rest}`;
}

const RELEASE_VERSION = /^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/**
 * The version recorded in a group's import/tooling.json: the release in RELEASE_FILE when the tool root has one, otherwise the short commit of the tool root's checkout.
 * @param {string} [root] The tool root; defaults to TOOL_ROOT.
 * @returns {Promise<string>} For example "v0.2.0" or "e82ced3".
 * @throws {Error} When RELEASE_FILE exists but holds no version of the form vN.N.N, with an optional -suffix; when RELEASE_FILE cannot be read; or, without RELEASE_FILE, when Git cannot name a commit.
 */
export async function readToolingVersion(root = TOOL_ROOT) {
  let text;
  try {
    text = await readFile(join(root, RELEASE_FILE), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return createGit({ cwd: root }).run("rev-parse", "--short", "HEAD");
  }
  let version;
  try {
    version = JSON.parse(text)?.version;
  } catch {
    version = undefined;
  }
  if (typeof version !== "string" || !RELEASE_VERSION.test(version)) throw new Error(`${RELEASE_FILE} in ${root} holds no version of the form vN.N.N`);
  return version;
}
