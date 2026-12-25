// tooling/scripts/import/gate/division-pin.mjs
// Who may change the DivisionPin and the owner team's decisions, and when (B56, ADR 0018).
import { canonicalJson } from "../lib/canonical-json.mjs";
import { REVIEW_PATH } from "../lib/division-review.mjs";
import { GROUP_CONFIG_FILE } from "../lib/group-config.mjs";
import { displayField } from "../lib/safe-text.mjs";

/**
 * Keeps the DivisionPin and the review record to division Export pull requests (B56, ADR 0018). Once the base branch has a division extract:
 * - a pull request that is not a division Export pull request may change neither the group config's divisionEvidence section nor import/division-review.json;
 * - a division Export pull request may change the repository and the source id, but its manifest's source repository must be the merge base manifest's.
 * @param {{base: import("../lib/group-config.mjs").GroupConfig|null, head: import("../lib/group-config.mjs").GroupConfig|null, published: boolean, divisionExport: boolean, reviewChanged: boolean, sources: {before: string|null, after: string|null}}} input The configs at the merge base and the head; whether the base branch has a division extract; whether this is a division Export pull request; whether it changes the review record; and the source url in the merge base's and the head's manifests (null when absent or not read).
 * @returns {string[]} Problems.
 */
export function checkDivisionPin({ base, head, published, divisionExport, reviewChanged, sources }) {
  if (!published) return [];
  if (divisionExport) {
    const { before, after } = sources;
    return before && after && before !== after
      ? [`The extract's source repository changed from ${displayField(before)} to ${displayField(after)}. An extract holds one source repository's evidence, so this system's evidence goes in a new group.`]
      : [];
  }
  const problems = [];
  if (canonicalJson(base?.divisionEvidence ?? null) !== canonicalJson(head?.divisionEvidence ?? null)) {
    problems.push(`In ${GROUP_CONFIG_FILE}, divisionEvidence changes only in a division Export pull request, because the DivisionPin must name what the published extract was read from.`);
  }
  if (reviewChanged) problems.push(`${REVIEW_PATH} changes only in a division Export pull request, so that each decision is published with the facts it changes.`);
  return problems;
}
