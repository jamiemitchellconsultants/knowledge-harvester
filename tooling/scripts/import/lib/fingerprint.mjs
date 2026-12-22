// The pull request fingerprint the /init-repo baseline's ai-fingerprint check requires in every pull request body:
// the first 12 hex characters of the SHA-256 of `git diff <merge-base> <head>`. Export pull requests carry it too,
// so a protected group repository accepts them; the export run works it out, because the owner team cannot.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

/** The footer line the ai-fingerprint check looks for, as a multiline pattern. */
export const FINGERPRINT_PATTERN = /^AI-Fingerprint: sha256:[0-9a-f]{12}$/m;

/**
 * The footer line for a fingerprint.
 * @param {string} fingerprint 12 hex characters.
 * @returns {string} "AI-Fingerprint: sha256:<fingerprint>".
 */
export function fingerprintLine(fingerprint) {
  return `AI-Fingerprint: sha256:${fingerprint}`;
}

/** Runs git and returns its raw standard output as bytes, so the hash sees exactly what the workflow's pipe sees. */
function gitBytes(cwd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    const out = [];
    let err = "";
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => { err += chunk; });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`git ${args[0]} failed (exit ${code}): ${err.trim().split("\n")[0]}`))));
  });
}

/**
 * The fingerprint of a pull request from head into base, as the ai-fingerprint workflow computes it.
 * @param {{cwd: string, base: string, head: string}} input A checkout holding both revisions, and the two revisions.
 * @returns {Promise<string>} 12 hex characters.
 * @throws {Error} When git fails, for example when a revision is missing.
 */
export async function prFingerprint({ cwd, base, head }) {
  const mergeBase = (await gitBytes(cwd, ["merge-base", base, head])).toString("utf8").trim();
  const diff = await gitBytes(cwd, ["diff", mergeBase, head]);
  return createHash("sha256").update(diff).digest("hex").slice(0, 12);
}
