// Loads the group repository's own OntologyKit module at run time (ADR 0005). It lives in lib/ because every
// delivery scope installs lib/, and both the gate and the Vocabulary tooling need it.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const KIT_MODULE = "scripts/owl-ontology.mjs";

/**
 * Loads the group repository's own kit module (scripts/owl-ontology.mjs) at run time.
 * @param {string} cwd Repository root.
 * @returns {Promise<{parseTurtle: Function, triplesToModel: Function, modelToTriples: Function, serializeTurtle: Function, ttlPathFor: Function}>} The kit functions.
 * @throws {Error} "The ontology kit is not installed: scripts/owl-ontology.mjs is missing" when absent.
 */
export async function loadKit(cwd) {
  const path = join(cwd, KIT_MODULE);
  if (!existsSync(path)) throw new Error(`The ontology kit is not installed: ${KIT_MODULE} is missing`);
  return import(pathToFileURL(path).href);
}
