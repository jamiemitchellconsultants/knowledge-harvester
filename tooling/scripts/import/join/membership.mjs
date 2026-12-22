// Join's membership file and final namespace check (B40, B72): the file division-ontology reads to find the group's
// Turtle ontology, written only when no target division's catalog clashes with the group's namespace.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "../lib/canonical-json.mjs";
import { sourcesOf } from "../lib/group-config.mjs";
import { createStageReport } from "../lib/stage-report.mjs";
import { loadKit } from "../lib/ontology-kit.mjs";
import { checkNamespaceAvailability } from "../extract/namespace-check.mjs";
import { MEMBERSHIP_FILE } from "../lib/division-relationships.mjs";
import { REUSED_PREFIX, declaredTerms, readReusedTerms } from "../lib/reused-terms.mjs";

/** The membership file division-ontology reads. */
export { MEMBERSHIP_FILE } from "../lib/division-relationships.mjs";

/**
 * The membership file contents for the group (B40).
 * @param {{namespace: string, ontologyPath: string}} input The group namespace and the Turtle path ("docs/ontology.ttl").
 * @returns {{schemaVersion: 1, ontologyPath: string, namespace: string}} The contents.
 */
export function membershipFor({ namespace, ontologyPath }) {
  return { schemaVersion: 1, ontologyPath, namespace };
}

/**
 * The final namespace check for Join (B40, B72): "clash" when any target clashes; "pending" when none clashes but any catalog is unavailable (even if the advisory check found no clash); "clear" otherwise.
 * @param {{namespace: string, divisions: string[], repo: string, gh: import("../lib/gh.mjs").Gh}} input As for checkNamespaceAvailability.
 * @returns {Promise<{status: "clear"|"clash"|"pending", results: import("../extract/namespace-check.mjs").DivisionNamespaceResult[]}>} The verdict and per-division results.
 */
export async function checkJoinNamespace({ namespace, divisions, repo, gh }) {
  const availability = await checkNamespaceAvailability({ namespace, divisions, repo, gh });
  const results = availability.status === "checked" ? availability.results : [];
  const status = results.some((r) => r.result === "clash") ? "clash"
    : results.some((r) => r.result === "unavailable") ? "pending" : "clear";
  return { status, results };
}

/** The Turtle path for the head ontology.config.json, using the repository's kit, or .md → .ttl when the kit is absent. */
async function turtlePath(cwd) {
  const configPath = join(cwd, "ontology.config.json");
  const ontologyPath = existsSync(configPath) ? (JSON.parse(readFileSync(configPath, "utf8")).ontologyPath ?? "docs/ontology.md") : "docs/ontology.md";
  try {
    const kit = await loadKit(cwd);
    return kit.ttlPathFor(ontologyPath);
  } catch {
    return ontologyPath.replace(/\.md$/, ".ttl");
  }
}

/**
 * Why a vocabulary cannot join a division (B9, ADR 0013): it declares no term of its own.
 * @param {{triples: {subject: string, predicate: string, object: string}[], sourceUrl: string|null}} input The vocabulary and the source's address.
 * @returns {string|null} "The vocabulary only reuses terms from <address>, so a division would find nothing declared here. Join that repository itself instead.", or null.
 */
export function emptyVocabularyProblem({ triples, sourceUrl }) {
  if (declaredTerms(triples).length || !readReusedTerms(triples).length) return null;
  return `The vocabulary only reuses terms from ${sourceUrl ?? "the source repository"}, so a division would find nothing declared here. Join that repository itself instead.`;
}

/** The vocabulary's triples, or none when the Turtle or the kit is not there. */
async function vocabularyTriples(cwd) {
  const file = join(cwd, await turtlePath(cwd));
  if (!existsSync(file)) return [];
  const text = readFileSync(file, "utf8");
  // Only a reference matters here, and without one the kit is not needed.
  return text.includes(`:${REUSED_PREFIX}`) ? (await loadKit(cwd)).parseTurtle(text) : [];
}

/**
 * Writes the membership file and runs the final namespace check. On a clash it writes nothing and stops, naming the clash. A vocabulary that only reuses the source's terms stops first, before any catalog is read.
 * @param {{cwd: string, config: import("../lib/group-config.mjs").GroupConfig, repo: string, gh: import("../lib/gh.mjs").Gh}} input Context.
 * @returns {Promise<{written: boolean, check: Awaited<ReturnType<typeof checkJoinNamespace>>|null, report: import("../lib/stage-report.mjs").StageReport}>} The result; check is null when the namespace check did not run.
 */
export async function prepareMembership({ cwd, config, repo, gh }) {
  const empty = sourcesOf(config).includes("repository")
    ? emptyVocabularyProblem({ triples: await vocabularyTriples(cwd), sourceUrl: config.repository?.url ?? null }) : null;
  if (empty) {
    const report = createStageReport({
      stage: "Join", outcome: "failed", summary: `${empty} ${MEMBERSHIP_FILE} was not written.`,
      nextAction: "Decide whether to join the source repository itself, or to add terms of the group's own", role: "owner team",
    });
    return { written: false, check: null, report };
  }
  const check = await checkJoinNamespace({ namespace: config.namespace, divisions: config.divisions, repo, gh });
  if (check.status === "clash") {
    const report = createStageReport({
      stage: "Join", outcome: "failed",
      summary: `The namespace ${config.namespace} clashes with a target division's catalog, so ${MEMBERSHIP_FILE} was not written.`,
      affected: check.results.filter((r) => r.result === "clash").map((r) => `${r.division}: ${r.detail}`),
      nextAction: "Agree a different namespace or resolve the clash with the division stewards", role: "owner team",
    });
    return { written: false, check, report };
  }
  const ontologyPath = await turtlePath(cwd);
  writeFileSync(join(cwd, MEMBERSHIP_FILE), canonicalJson(membershipFor({ namespace: config.namespace, ontologyPath })));
  const report = check.status === "pending"
    ? createStageReport({
      stage: "Join", outcome: "pending",
      summary: `${MEMBERSHIP_FILE} was written, but the final namespace check could not read every target division's catalog.`,
      outputs: [MEMBERSHIP_FILE],
      awaiting: check.results.filter((r) => r.result === "unavailable").map((r) => `final namespace check for ${r.division} (catalog could not be read)`),
      nextAction: "Retry import-join check when the catalog can be read", role: "owner team",
    })
    : createStageReport({
      stage: "Join", outcome: "succeeded",
      summary: `${MEMBERSHIP_FILE} was written and no target division's catalog clashes with ${config.namespace}.`,
      outputs: [MEMBERSHIP_FILE],
    });
  return { written: true, check, report };
}
