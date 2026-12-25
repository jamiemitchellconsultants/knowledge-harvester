// Reads branch protection for preflight and check, neither of which may stop because GitHub refuses the answer.
import { CommandError } from "../../tooling/scripts/import/lib/exec.mjs";
import { isNotFound } from "../../tooling/scripts/import/lib/gh.mjs";

/**
 * @typedef {object} ProtectionReading
 * @property {object|null} protection The branch's protection, or null when there is none or it cannot be read.
 * @property {string|null} refusal GitHub's reason when it cannot be read, otherwise null.
 * @property {string|null} remedy What puts a refusal right, as one sentence, otherwise null.
 */

/**
 * Reads a branch's protection, reading only.
 * GitHub refuses a repository whose plan does not allow protection before it looks for the branch, so this also answers for an empty repository.
 * @param {import("../../tooling/scripts/import/lib/gh.mjs").Gh} gh The wrapper for the group repository.
 * @param {string} branch The branch.
 * @returns {Promise<ProtectionReading>} The protection, or why it cannot be read. A branch that does not exist or is not protected has neither.
 * @throws {Error} Any error other than a failed gh call.
 */
export async function readProtection(gh, branch) {
  try {
    return { protection: await gh.api(gh.repoPath(`/branches/${branch}/protection`)), refusal: null, remedy: null };
  } catch (error) {
    if (isNotFound(error)) return { protection: null, refusal: null, remedy: null };
    if (!(error instanceof CommandError)) throw error;
    const refusal = String(error.stderr ?? "").trim().split("\n")[0].replace(/^gh: /, "") || error.message;
    const remedy = /upgrade to github/i.test(refusal)
      ? "Make the repository public, or move its owner to a paid GitHub plan."
      : "Put right what GitHub reports.";
    return { protection: null, refusal, remedy };
  }
}
