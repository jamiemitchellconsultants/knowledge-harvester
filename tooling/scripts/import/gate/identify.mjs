// Identifies which ImportPhase a pull request belongs to (C9, B78): by a closing reference to a phase
// sub-issue first, then by the phase marker in its body.
import { markedPhase } from "./tracking.mjs";

/**
 * The issue numbers a pull request will close, from `gh pr view <n> --repo <repo> --json closingIssuesReferences`.
 * @param {import("../lib/gh.mjs").Gh} gh The wrapper.
 * @param {number} prNumber The pull request.
 * @returns {Promise<number[]>} Issue numbers.
 */
export async function closingIssueNumbers(gh, prNumber) {
  const stdout = await gh.run(["pr", "view", String(prNumber), "--repo", gh.repo, "--json", "closingIssuesReferences"]);
  const parsed = JSON.parse(stdout || "{}");
  return (parsed.closingIssuesReferences ?? []).map((reference) => reference.number);
}

/**
 * Identifies a phase pull request: first by a closing reference to a phase sub-issue, then by a body marker.
 * @param {{body: string|null, closing: number[], phaseIssues: Partial<Record<string, import("./tracking.mjs").PhaseIssue>>}} input Body, closing references and phase issues.
 * @returns {"Export"|"Vocabulary"|"Graph"|"Join"|null} The phase, or null for an ordinary pull request.
 */
export function identifyPhase({ body, closing, phaseIssues }) {
  for (const [phase, issue] of Object.entries(phaseIssues)) {
    if (issue && closing.includes(issue.number)) return phase;
  }
  return markedPhase(body);
}
