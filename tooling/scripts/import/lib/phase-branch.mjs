// The branch that a phase publishes from, when the phase can run more than once (ADR 0014). A later round moves the
// branch, so nothing on it may be lost, and no pull request may be open from it.

/** @typedef {import("./git.mjs").Git} Git A wrapper on the group checkout. */
/** @typedef {import("./gh.mjs").Gh} Gh A wrapper on GitHub. */

/**
 * Says why a phase's branch cannot take this round's commit, or null when it can: it does not exist, it is checked out, or HEAD already contains it.
 * A local branch that holds an earlier round's commit HEAD does not contain would be lost, so it is never reset.
 * @param {{git: Git, branch: string, round: string}} input A wrapper, the branch and the round's name in messages, such as "vocabulary".
 * @returns {Promise<string|null>} The reason, or null.
 */
export async function phaseBranchProblem({ git, branch, round }) {
  const exists = await git.run("rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).then(() => true, () => false);
  if (!exists) return null;
  if ((await git.run("rev-parse", "--abbrev-ref", "HEAD")) === branch) return null;
  const contained = await git.run("merge-base", "--is-ancestor", branch, "HEAD").then(() => true, () => false);
  if (contained) return null;
  return `${branch} holds an earlier ${round} round that this branch does not contain, so publishing here would lose it.`;
}

/**
 * The open pull request from a phase's branch in this repository.
 * @param {{gh: Gh, branch: string}} input A wrapper and the branch.
 * @returns {Promise<{number: number, headSha: string}|null>} The pull request, or null.
 */
export async function findOpenPhasePr({ gh, branch }) {
  const pulls = await gh.api(gh.repoPath(`/pulls?state=open&head=${gh.repo.split("/")[0]}:${branch}`));
  const pr = Array.isArray(pulls) ? pulls.find(({ head }) => head?.sha) : null;
  return pr ? { number: pr.number, headSha: pr.head.sha } : null;
}
