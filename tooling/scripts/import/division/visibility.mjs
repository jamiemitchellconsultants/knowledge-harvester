// tooling/scripts/import/division/visibility.mjs
// Division evidence reaches more readers than the division has only with the source's agreement (B59): the source
// repository is itself as visible as the group, or the source owner's approval is recorded. GitHub's visibility is
// the only thing that can be compared cheaply, so equal visibility is stated for the reviewers, not decided here.
import { codeSpan } from "../lib/safe-text.mjs";

/** How widely each GitHub visibility reaches, from narrowest. */
export const VISIBILITY_RANK = { private: 0, internal: 1, public: 2 };

/**
 * Reads the group repository's and the division's visibility through the member's gh sign-in (B59, B15).
 * @param {{gh: import("../lib/gh.mjs").Gh, division: string}} input The group repository's wrapper, and the division as "owner/name".
 * @returns {Promise<{refused: string} | {group: string, division: string}>} Refused when either cannot be read on GitHub or a visibility is unknown; otherwise both visibilities.
 */
export async function compareVisibility({ gh, division }) {
  let group, other;
  try {
    group = (await gh.api(gh.repoPath("")))?.visibility;
  } catch {
    return { refused: "Could not read the group repository on GitHub. Check your sign-in with gh auth status." };
  }
  try {
    other = (await gh.api(`repos/${division}`))?.visibility;
  } catch {
    return { refused: `Could not read the division repository ${division} on GitHub with your own sign-in, so nothing was read. Check that you can read it.` };
  }
  if (!(group in VISIBILITY_RANK) || !(other in VISIBILITY_RANK)) return { refused: "GitHub did not say how widely the group and division repositories are visible, so nothing was read." };
  return { group, division: other };
}

/**
 * Reads only the visibility of the source repository a projection names (B59). It never reads the repository's content.
 * @param {{gh: import("../lib/gh.mjs").Gh, url: string, host: string}} input The wrapper, the source's url, and the group's GitHub host, such as "github.com".
 * @returns {Promise<"private"|"internal"|"public">} The visibility; "private" when the url is not https://<host>/<owner>/<name>, the lookup fails, or the answer is unknown.
 */
export async function sourceVisibility({ gh, url, host }) {
  if (!URL.canParse(url)) return "private";
  const address = new URL(url);
  const match = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(address.pathname);
  if (address.protocol !== "https:" || address.hostname !== host || !match) return "private";
  try {
    const visibility = (await gh.api(`repos/${match[1]}/${match[2]}`))?.visibility;
    return visibility in VISIBILITY_RANK ? visibility : "private";
  } catch {
    return "private";
  }
}

/**
 * The readers approval reference as the Warnings section and the stage report show it (B59). The member wrote it, so it is shown as a link only when it is nothing but a plain https address, and otherwise as a code span, in which GitHub notifies nobody for an @name and closes no issue for a closing keyword.
 * @param {string} reference The recorded reference.
 * @returns {string} The address, or the code span.
 */
function referenceText(reference) {
  return /^https:\/\/[\w./#~-]+$/.test(reference) ? reference : codeSpan(reference);
}

/**
 * Decides whether division evidence may reach the group's readers (B59), and what the Warnings section says.
 * @param {{group: string, division: string, divisionName: string, source: string|null, approval: import("../lib/division-review.mjs").DivisionReview["readersApproval"]}} input Both visibilities, the division as "owner/name", the source's visibility (null when not yet looked up), and the recorded approval.
 * @returns {{refused: string} | {warnings: string[], needsSource: boolean}} Refused when the group is wider and neither the source nor an approval covers it; needsSource is true when the group is wider, no approval covers it and the source has not been looked up yet.
 */
export function readersDecision({ group, division, divisionName, source, approval }) {
  const rank = (visibility) => VISIBILITY_RANK[visibility];
  if (rank(group) < rank(division)) return { warnings: [], needsSource: false };
  if (rank(group) === rank(division)) {
    return { warnings: [`The group repository and the division repository ${divisionName} are both ${group}, so who can read each could not be compared.`], needsSource: false };
  }
  const wider = `The group repository is ${group} and the division repository ${divisionName} is ${division}.`;
  if (approval && rank(approval.visibility) >= rank(group)) {
    return { warnings: [`${wider} The source owner agreed to ${approval.visibility === "internal" ? "an internal" : "a public"} readership: ${referenceText(approval.reference)}.`], needsSource: false };
  }
  if (source === null) return { warnings: [], needsSource: true };
  if (rank(source) >= rank(group)) {
    return { warnings: [`${wider} The source repository is ${source}, so its evidence reaches no reader who could not already read the source.`], needsSource: false };
  }
  return {
    refused: `The group repository is ${group} and the division repository ${divisionName} is ${division}, and the source repository is private or could not be read, so its evidence would reach readers the source did not agree to. Nothing was written. Record the source owner's agreement with --readers-approved <reference>, or use a group repository no more widely visible than the division.`,
  };
}
