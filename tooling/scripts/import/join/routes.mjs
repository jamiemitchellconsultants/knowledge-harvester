// What a repository administrator must do for each target division to read this repository (B41, ADR 0008).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DECLARATION_FILE } from "../lib/division-relationships.mjs";

/** The organisation of an "owner/repo" name, lower-cased. */
const organisation = (name) => name.split("/")[0].toLowerCase();

/**
 * What a repository administrator must do for each division (B41): grant the division's source-read App when the division is in the same organisation as the repository; otherwise use the division's steward-registered route. When relationshipNames is given, a steward-registered action asks the stewards to add it to the source's sources.json entry.
 * @param {{repo: string, divisions: string[], relationshipNames: {division: string, namespace: string}[]|null}} input This repository, the target divisions, and the relationshipNames items from .division-relationships.json (null when the group published no graph).
 * @returns {{division: string, route: "app-grant"|"steward-registered", action: string}[]} One entry per division, in config order.
 */
export function adminActions({ repo, divisions, relationshipNames }) {
  return divisions.map((division) => {
    if (organisation(division) === organisation(repo)) {
      return {
        division, route: "app-grant",
        action: `Add ${repo} to the ${division} source-read App's selected repositories (needs administrator access to ${repo}), then wait for its next sync.`,
      };
    }
    let action = `Ask the ${division} stewards to register ${repo} as a source (steward-registered route); grant their sync App read access if they ask for it.`;
    if (relationshipNames) {
      action += ` Because ${repo} publishes a source graph, ask them to add this to its sources.json entry: "relationshipNames": ${JSON.stringify(relationshipNames)}`;
    }
    return { division, route: "steward-registered", action };
  });
}

/**
 * Reads the relationshipNames items from the repository's .division-relationships.json (DECLARATION_FILE in lib/division-relationships.mjs).
 * @param {string} cwd Repository root.
 * @returns {{division: string, namespace: string}[]|null} The items, or null when the file is absent because the group published no graph.
 * @throws {Error} ".division-relationships.json is invalid: <reason>" when the file is not JSON or has no relationshipNames array.
 */
export function readRelationshipNames(cwd) {
  const path = join(cwd, DECLARATION_FILE);
  if (!existsSync(path)) return null;
  let data;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${DECLARATION_FILE} is invalid: ${error.message}`);
  }
  if (!Array.isArray(data?.relationshipNames)) throw new Error(`${DECLARATION_FILE} is invalid: relationshipNames must be an array`);
  return data.relationshipNames;
}
