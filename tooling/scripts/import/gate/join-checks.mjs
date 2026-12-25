// The ImportGate's Join phase checks (B42, B66): the membership file agrees with the group config and the
// Turtle ontology it points at, and the group's declared terms stay in its namespace.
import { MEMBERSHIP_FILE } from "../lib/division-relationships.mjs";
import { checkDeclaredNamespace } from "./vocabulary-checks.mjs";

/**
 * The Join phase checks (B42, B66):
 * - the membership file must exist;
 * - its namespace and ontologyPath must match the group config's namespace and the Turtle path;
 * - the declared terms must be in the namespace (checkDeclaredNamespace).
 * @param {{membershipText: string|null, config: import("../lib/group-config.mjs").GroupConfig, ttlPath: string, ttlText: string|null, kitNamespace: string, parseTurtle: Function}} input Head files and config.
 * @returns {string[]} Problems naming each difference.
 */
export function checkJoin({ membershipText, config, ttlPath, ttlText, kitNamespace, parseTurtle }) {
  if (membershipText === null) return [`${MEMBERSHIP_FILE} is missing at the head commit.`];
  let membership;
  try {
    membership = JSON.parse(membershipText);
  } catch (error) {
    return [`${MEMBERSHIP_FILE} is not valid JSON: ${error.message}`];
  }
  const problems = [];
  if (membership?.namespace !== config.namespace) {
    problems.push(`${MEMBERSHIP_FILE} namespace (${membership?.namespace}) differs from confluence-import.json namespace (${config.namespace}).`);
  }
  if (membership?.ontologyPath !== ttlPath) {
    problems.push(`${MEMBERSHIP_FILE} ontologyPath (${membership?.ontologyPath}) differs from the Turtle ontology (${ttlPath}).`);
  }
  if (ttlText === null) {
    problems.push(`${ttlPath} is missing at the head commit.`);
    return problems;
  }
  problems.push(...checkDeclaredNamespace({ ttlText, namespace: config.namespace, kitNamespace, parseTurtle, ttlPath }));
  return problems;
}
