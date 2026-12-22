import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { addressHoldsCredential } from "../lib/group-config.mjs";
import { sourceAddress } from "./access.mjs";
import { describeFailure, HelperError } from "./cli-support.mjs";
import { createSourceGit } from "./git-runner.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

// A command on the bare clone does not see the checkout's own configuration, so carry its SSH settings in memory only.
// The command stays as the member wrote it: Git recognises plink and its port option by the command's first word.
async function transport(env, cwd, url) {
  const git = createSourceGit({ env: { ...env }, url });
  for (const [variable, setting] of [["GIT_SSH_COMMAND", "core.sshCommand"], ["GIT_SSH_VARIANT", "ssh.variant"]]) {
    if (env[variable]) continue;
    const result = await git(["config", "-z", "--get", setting], { cwd, allowFailure: true });
    if (result.code === 0) env[variable] = result.stdout.toString().slice(0, -1);
    else if (result.code !== 1) throw new HelperError("Could not read the Git SSH configuration.");
  }
  return createSourceGit({ env, url });
}

/**
 * A path as the tooling shows it. A name that is not UTF-8 gets Git's own escape for each byte above 127, so that names which differ stay different.
 * @param {Buffer} name The name as Git gives it.
 * @returns {{path: string, escaped?: true}} The path; escaped marks one that does not name the file.
 */
export function pathOf(name) {
  if (isUtf8(name)) return { path: name.toString() };
  const path = [...name].map((byte) => (byte < 0x80 ? String.fromCharCode(byte) : "\\" + byte.toString(8))).join("");
  return { path, escaped: true };
}

/**
 * Splits what git prints with -z.
 * @param {Buffer} listing The output.
 * @returns {Buffer[]} Its entries.
 */
export function splitEntries(listing) {
  const entries = [];
  for (let start = 0, end; (end = listing.indexOf(0, start)) !== -1; start = end + 1) entries.push(listing.subarray(start, end));
  return entries;
}

function failed(what, error) {
  if (error instanceof HelperError) return error;
  return new HelperError(error.reason ? `${what}: ${error.reason}.` : `${what}. ${describeFailure(error)}`);
}

function usable(folder, address) {
  try {
    const info = lstatSync(folder);
    return info.isDirectory() && (!process.getuid || (info.uid === process.getuid() && !(info.mode & 0o077)))
      && existsSync(join(folder, "HEAD")) && readFileSync(join(folder, "complete"), "utf8") === digest(address);
  } catch {
    return false;
  }
}

function readBlobs(output, ids) {
  const result = new Map();
  let offset = 0;
  for (const id of ids) {
    const end = output.indexOf(10, offset);
    const [actual, type, size] = output.toString("ascii", offset, end).split(" ");
    if (end < 0 || actual !== id || type !== "blob" || !/^\d+$/.test(size)) throw new HelperError("Could not read a source blob.");
    offset = end + 1 + Number(size);
    if (output[offset] !== 10) throw new HelperError("Incomplete source blob.");
    result.set(id, output.subarray(end + 1, offset));
    offset++;
  }
  return result;
}

function sourceReader(run, partial) {
  const git = async (...args) => (await run(args)).stdout;
  const present = async (commit) => (await run(["cat-file", "-e", commit + "^{commit}"], { allowFailure: true })).code === 0;
  const missing = new Set();
  return {
    async resolve(name) {
      if (!name || name.startsWith("-")) return null;
      const refs = ["refs/heads/" + name, "refs/tags/" + name];
      if (name === "HEAD" || /^[0-9a-f]{7,40}$/i.test(name)) refs.push(name);
      for (const ref of refs) {
        if (ref.startsWith("refs/") && (await run(["check-ref-format", ref], { allowFailure: true })).code) continue;
        const result = await run(["rev-parse", "--verify", "--quiet", ref + "^{commit}"], { allowFailure: true });
        if (!result.code) return result.stdout.toString().trim();
      }
      return null;
    },
    async tree(commit) {
      if (!objectId.test(commit)) throw new HelperError("Invalid source commit.");
      const listing = await git("ls-tree", "-r", "-z", "--full-tree", commit);
      if (partial) {
        const objects = await git("rev-list", "--objects", "--missing=print", "--no-object-names", "--no-walk", commit);
        for (const line of objects.toString().split("\n")) if (line.startsWith("?")) missing.add(line.slice(1));
      }
      return splitEntries(listing).map((entry) => {
        const tab = entry.indexOf(9);
        const [mode, type, contentId] = entry.toString("ascii", 0, tab).split(" ");
        return { mode, type, contentId, ...pathOf(entry.subarray(tab + 1)) };
      }).sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
    },
    async blobs(ids) {
      const unique = [...new Set(ids)];
      if (!unique.length) return new Map();
      if (!unique.every((id) => objectId.test(id))) throw new HelperError("Invalid source blob.");
      const wanted = unique.filter((id) => missing.has(id));
      if (wanted.length) {
        await run(["-c", "fetch.negotiationAlgorithm=noop", "fetch", "--quiet", "origin", "--no-tags",
          "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none", "--stdin"],
          { input: wanted.join("\n") + "\n", allowFailure: true });
      }
      const { stdout } = await run(["cat-file", "--batch"], { input: unique.join("\n") + "\n" });
      const result = readBlobs(stdout, unique);
      for (const id of wanted) missing.delete(id);
      return result;
    },
    async has(commit) {
      if (!objectId.test(commit)) return false;
      if (await present(commit)) return true;
      await run(["fetch", "--quiet", "--recurse-submodules=no", "origin", commit], { allowFailure: true });
      return present(commit);
    },
    async git(...args) {
      if (!["rev-parse", "ls-tree", "cat-file", "rev-list", "log", "diff", "diff-tree", "show", "merge-base"].includes(args[0])) {
        throw new HelperError("Expected a read-only source command.");
      }
      return git(...args);
    },
  };
}

/** @typedef {{path: string, mode: string, type: "blob"|"commit", contentId: string, escaped?: true}} TreeEntry One entry of the tree at the commit. escaped marks a name that is not UTF-8: path then shows each byte above 127 as a backslash and three octal digits, as Git does, and does not name the file. */
/**
 * @typedef {object} SourceReader The only way to the source's contents (ADR 0009).
 * @property {(name: string) => Promise<string|null>} resolve A branch, a tag, a commit or HEAD as a full commit, or null. A branch wins over a tag of the same name.
 * @property {(commit: string) => Promise<TreeEntry[]>} tree Every entry at a commit, sorted by path in byte order.
 * @property {(ids: string[]) => Promise<Map<string, Buffer>>} blobs The contents of blobs, fetched in one request where the clone left them out.
 * @property {(commit: string) => Promise<boolean>} has Whether the clone holds a commit; it tries to fetch one it lacks.
 * @property {(...args: string[]) => Promise<Buffer>} git Any other read-only git command in the clone.
 */

/**
 * The clone's folder for a group checkout: "repository-export-" and 12 hex characters of the SHA-256 of the checkout's real path, under the operating system's temporary folder. Never print it.
 * @param {string} cwd The group checkout.
 * @param {string} [purpose] Added to the hashed text, for a clone that must not touch a run's own (default none).
 * @returns {string} The folder.
 */
export function cloneFolder(cwd, purpose = "") {
  return join(tmpdir(), "repository-export-" + digest(realpathSync(cwd) + purpose).slice(0, 12));
}

/**
 * Opens the source, cloning when there is no usable clone or fresh is set. The clone is bare, shares no files with a local source, and leaves file contents out where the host can (ADR 0009).
 * @param {{cwd: string, url: string, env: Record<string, string|undefined>, fresh?: boolean, purpose?: string}} options The checkout, the configured address, the environment, whether to remove an earlier clone first, and the purpose of a clone beside a run's own, as for cloneFolder.
 * @returns {Promise<SourceReader>} The reader.
 * @throws {HelperError} When git cannot clone, with the reason where it is known; the message does not hold the address or the folder.
 */
export async function openSource(options) {
  const { cwd, url, env, fresh, purpose } = options;
  const folder = cloneFolder(cwd, purpose);
  const address = sourceAddress(url, cwd);
  try {
    if (addressHoldsCredential(url)) throw new HelperError("Invalid source address.");
    const isolated = { ...env, GIT_NO_REPLACE_OBJECTS: "1" };
    for (const key of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) {
      delete isolated[key];
    }
    const git = await transport(isolated, cwd, url);
    const gitOptions = ["-c", "core.hooksPath=" + join(folder, "disabled-hooks")];
    if (fresh || !usable(folder, address)) {
      removeClone(cwd, purpose);
      mkdirSync(folder, { mode: 0o700 });
      // Git would copy a local source's object files one by one, and its own background maintenance can remove one meanwhile.
      const how = isAbsolute(address) ? "--no-local" : "--filter=blob:none";
      await git([...gitOptions, "clone", "--quiet", "--bare", how, "--template=", "--", address, folder], { cwd });
      writeFileSync(join(folder, "complete"), digest(address));
    }
    const run = async (args, settings) => {
      try {
        // Stay in the checkout, where a relative SSH command means the same as in preflight.
        return await git([...gitOptions, "--git-dir=" + folder, ...args], { cwd, ...settings });
      } catch (error) {
        throw failed("Could not read the source repository", error);
      }
    };
    const partial = !isAbsolute(address) && (await run(["config", "--bool", "remote.origin.promisor"], { allowFailure: true })).stdout.toString().trim() === "true";
    return sourceReader(run, partial);
  } catch (error) {
    removeClone(cwd, purpose);
    throw failed("Could not clone the source repository", error);
  }
}

/**
 * Removes the clone, if any (B27).
 * @param {string} cwd The group checkout.
 * @param {string} [purpose] As for cloneFolder.
 * @returns {void}
 */
export function removeClone(cwd, purpose) {
  try {
    rmSync(cloneFolder(cwd, purpose), { recursive: true, force: true, maxRetries: 5 });
  } catch {
    throw new HelperError("Could not remove the temporary source copy.");
  }
}
