// Recording that someone who knows the system confirmed a fact (B60, B62).
import { quoted, textProblem } from "./wording.mjs";

/** @typedef {import("./progress.mjs").RepositoryProgress} RepositoryProgress The saved export. */

const MOST_CHARACTERS = 1000;
const NOT_A_LINK = "the record needs an https link without user information, such as one to a comment on the Export sub-issue";

/**
 * A link as a page can hold it. The page's format ends a link at some characters that an address may hold, as one to a chat message does, so those are written as their escapes, which lead to the same place.
 * @param {unknown} record What the team gave.
 * @returns {{link: string} | {refused: string}} The link, or why it cannot be one. The refusal does not repeat it.
 */
function linkOf(record) {
  const problem = textProblem(record, MOST_CHARACTERS);
  if (problem) return { refused: `record: ${problem}; ${NOT_A_LINK}` };
  const text = record.trim();
  if (!/^https:\/\/\S+$/i.test(text) || !URL.canParse(text)) return { refused: NOT_A_LINK };
  const address = new URL(text);
  if (address.username || address.password) return { refused: NOT_A_LINK };
  return { link: address.href.replace(/[@()<>`]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()) };
}

/** Why a fact cannot be confirmed, or null. */
function factProblem(progress, id) {
  if (typeof id !== "string" || !Object.hasOwn(progress.facts, id)) return `${quoted(id)} is not a fact`;
  const { status, superseded, confirmation } = progress.facts[id];
  if (status === "offered") return `${id} is only offered; the team accepts it first`;
  if (superseded) return `${id} is superseded (${superseded.cause}), so there is nothing to confirm`;
  return confirmation === null ? null : `${id} is already confirmed, and a confirmation is not changed; correct the fact if it is wrong`;
}

/**
 * Records that someone who knows the system confirmed facts (B60, B62). It works on accepted new facts and on published ones, and changes nothing else about them.
 * @param {RepositoryProgress} progress The record of an open run.
 * @param {{facts: string[], record: string}} input The facts, and an https link to the record of who confirmed them, such as a comment on the Export sub-issue.
 * @returns {{refused: string} | {confirmed: string[]}} Refused for an unknown, offered or superseded fact, one that is already confirmed, or a record that is not an https link without user information. A refusal confirms none of the facts.
 */
export function confirmFacts(progress, { facts, record }) {
  const ids = [...new Set(facts)];
  if (!ids.length) return { refused: "confirm needs one or more facts" };
  const problems = ids.map((id) => factProblem(progress, id)).filter(Boolean);
  if (problems.length) return { refused: problems.join("; ") };
  const { link, refused } = linkOf(record);
  if (refused) return { refused };
  for (const id of ids) progress.facts[id].confirmation = link;
  return { confirmed: ids };
}
