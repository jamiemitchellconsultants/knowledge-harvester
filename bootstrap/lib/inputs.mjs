// The operator's bootstrap inputs: which repository, the sign-off, the owner team and the initial group config.
import { readFileSync } from "node:fs";

/**
 * @typedef {object} BootstrapInputs
 * @property {string} repo The group repository, "owner/name".
 * @property {string} signOffReference The data-transfer sign-off identifier.
 * @property {string} ownerTeam "org/team-slug".
 * @property {object} config The initial group config object (written to confluence-import.json by install); must parse with parseGroupConfig.
 */

/**
 * Reads bootstrap inputs from a JSON file. The repo and ownerTeam come from the top level, and config holds the rest. signOffReference is copied into config.
 * @param {string} path The inputs file.
 * @returns {BootstrapInputs} The inputs.
 * @throws {Error} When the file is missing or is not JSON.
 */
export function readInputs(path) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`cannot read the inputs file ${path}: ${error.message}`);
  }
  const config = { ...(raw.config ?? {}), signOffReference: raw.signOffReference ?? "", ownerTeam: raw.ownerTeam ?? "" };
  return { repo: raw.repo ?? "", signOffReference: raw.signOffReference ?? "", ownerTeam: raw.ownerTeam ?? "", config };
}
