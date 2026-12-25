// Identifies which ImportPhase a pull request belongs to (C9, B78): by a closing reference to a phase
// sub-issue first, then by the phase marker in its body. A pull request closes one phase sub-issue at most.
import { PHASES } from "../lib/tooling-manifest.mjs";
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
 * The phases whose sub-issue is among a pull request's closing references.
 * @param {{closing: number[], phaseIssues: Partial<Record<string, import("./tracking.mjs").PhaseIssue>>}} input Closing references and phase issues.
 * @returns {("Export"|"Vocabulary"|"Graph"|"Join")[]} The phases, in phase order whatever order the references or the issue numbers are in.
 */
export function closedPhases({ closing, phaseIssues }) {
  return PHASES.filter((phase) => phaseIssues[phase] && closing.includes(phaseIssues[phase].number));
}

/**
 * Checks that a pull request closes one phase sub-issue at most. The gate checks one phase, the one identifyPhase names, but merging closes every sub-issue referenced, so a second one would be completed with no check of its phase. No label opens this check.
 * @param {{closing: number[], phaseIssues: Partial<Record<string, import("./tracking.mjs").PhaseIssue>>}} input Closing references and phase issues.
 * @returns {string[]} One problem naming each closed phase and what to do; none when the pull request closes one phase sub-issue or none.
 */
export function checkOnePhaseClosed({ closing, phaseIssues }) {
  const closed = closedPhases({ closing, phaseIssues });
  if (closed.length < 2) return [];
  const named = closed.map((phase) => `${phase} (#${phaseIssues[phase].number})`);
  const list = `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`;
  return [
    `This pull request closes more than one phase sub-issue: ${list}. A phase pull request closes one sub-issue, because the gate checks one phase and merging would complete the others unchecked. Only the ${closed[0]} checks ran. Keep the "Closes" line for the phase this pull request delivers, delete the others, and open a separate pull request for each other phase.`,
  ];
}

/**
 * Identifies a phase pull request: first by a closing reference to a phase sub-issue, then by a body marker.
 * @param {{body: string|null, closing: number[], phaseIssues: Partial<Record<string, import("./tracking.mjs").PhaseIssue>>}} input Body, closing references and phase issues.
 * @returns {"Export"|"Vocabulary"|"Graph"|"Join"|null} The phase, or null for an ordinary pull request. When several phase sub-issues are closed, the earliest in phase order; checkOnePhaseClosed refuses such a pull request.
 */
export function identifyPhase({ body, closing, phaseIssues }) {
  return closedPhases({ closing, phaseIssues })[0] ?? markedPhase(body);
}
