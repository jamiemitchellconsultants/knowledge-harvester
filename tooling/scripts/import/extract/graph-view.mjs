// Keeps the kit's rendered view of a published graph current when the vocabulary changes. The kit works the view out
// from the vocabulary as well as the graph, so its own check fails a Vocabulary pull request that leaves the view behind.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { defaultExec } from "../lib/exec.mjs";

const RENDERER = "scripts/render-source-graph.mjs";
/** How the kit starts a view that it rendered; any other file at that place is the group's own. */
const RENDERED = "<!-- ontology-kit-source-graph ";

/**
 * Where the kit keeps the rendered view of a graph that HEAD holds.
 * @param {{cwd: string, git: import("../lib/git.mjs").Git}} input Root and a wrapper.
 * @returns {Promise<string|null>} The path, or null when no rendered view is committed.
 */
export async function committedView({ cwd, git }) {
  if (!existsSync(join(cwd, RENDERER))) return null;
  let settings;
  try {
    settings = JSON.parse(await git.show("HEAD", "ontology.config.json")).sourceGraph;
  } catch {
    return null;
  }
  if (settings?.enabled !== true) return null;
  const path = settings.markdownPath ?? `${settings.root}/README.md`;
  return (await git.show("HEAD", path))?.startsWith(RENDERED) ? path : null;
}

/**
 * Renders a published graph's view again when HEAD's vocabulary no longer matches it, and commits only the view. It changes no claim. Commit the vocabulary first, because the kit renders from a commit.
 * It renders from HEAD itself, since the commit that the old view was made from may be gone after a squash merge.
 * @param {{cwd: string, git: import("../lib/git.mjs").Git, exec?: import("../lib/exec.mjs").Exec}} input Root, a wrapper and an injectable exec, which runs the kit's script.
 * @returns {Promise<{rendered: boolean, problem: string|null}>} Whether a new view was committed; and why none could be, in the kit's words, or null. Neither when the group has no rendered view or it is current.
 * @throws {import("../lib/exec.mjs").CommandError} When git fails.
 */
export async function renderGraphView({ cwd, git, exec = defaultExec }) {
  const path = await committedView({ cwd, git });
  if (path === null || (await exec("node", [RENDERER, "--check"], { cwd })).code === 0) return { rendered: false, problem: null };
  const { code, stderr } = await exec("node", [RENDERER, "--source-rev", "HEAD"], { cwd });
  if (code !== 0) return { rendered: false, problem: stderr.trim().split("\n")[0] || `node ${RENDERER} exited ${code}` };
  await git.run("add", "--", path);
  await git.run("commit", "-m", "import(graph): generated source graph view");
  return { rendered: true, problem: null };
}
