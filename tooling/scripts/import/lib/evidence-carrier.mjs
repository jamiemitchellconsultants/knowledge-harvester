// What a later export does to what is already published (ADR 0014). The helper and the gate share it.
import { canonicalJson } from "./canonical-json.mjs";
import { scanText } from "./content-scanner.mjs";
import { WITHHELD_NOTICE } from "./extract-page.mjs";
import { recordedName } from "./extraction-records.mjs";
import { displayField } from "./safe-text.mjs";

/** @typedef {import("./extract-page.mjs").FactData} FactData One ExtractedFact. */
/** @typedef {import("./extract-page.mjs").FactCitation} FactCitation A PathCitation as a page shows it. */
/** @typedef {import("./repository-manifest.mjs").ManifestPath} ManifestPath One matched path. */
/**
 * @typedef {object} ReturnedCause Why one accepted item returned.
 * @property {"lines-changed"|"path-left"|"corrected"|"withheld"|"source-term-changed"} cause An EvidenceChange value.
 * @property {string|null} fact The superseded fact, or null for source-term-changed.
 * @property {string[]} replacements Current facts that replace it.
 * @property {string} reason Why, in words.
 * @property {{name: string, change: "dropped"|"redefined"|"clash", current: string|null, earlier: string|null}|null} sourceTerm For source-term-changed: the source's term, what happened, and its current and earlier descriptions.
 */
/** @typedef {{id: string, name: string, causes: ReturnedCause[]}} ReturnedItem One entry of returnedForReview, keyed by the accepted item's id, or "term:<Name>" for a declared term that has none. */

/**
 * The reason text for a withheld statement that a rule matched.
 * @param {string} label The rule.
 * @returns {string} The words.
 */
export const withheldReason = (label) => `a secret was suspected (${label})`;

const LEFT = ["excluded", "unsupported", "failed"];
const inOrder = (a, b) => (a.path === b.path ? a.lines[0] - b.lines[0] || a.lines[1] - b.lines[1] : a.path < b.path ? -1 : 1);

/** Why a cited path is no longer in the extract, or null. One that is gone from the source did not leave: its lines went. */
function whyLeft(path, now, state) {
  if (now === null) return null;
  const name = displayField(path), renamed = now === path ? null : displayField(now);
  if (!state) return renamed ? `${name} is now ${renamed}, which no path rule matches.` : `No path rule matches ${name} any more.`;
  if (!LEFT.includes(state.outcome)) return null;
  return `${name} is now ${renamed ? `${renamed}, which is ` : ""}${state.outcome}: ${displayField(state.reason)}`;
}

/**
 * Decides what happens to one published fact (B34, B35, B64, ADR 0014). The first that applies wins:
 * 1. its statement is suspected of holding a secret: withheld;
 * 2. the team corrected it: corrected, with the team's reason;
 * 3. a path it cites is at the later commit but excluded, not matched or unsupported: path-left, whether or not its lines changed;
 * 4. cited lines changed, or a path it cites is gone: lines-changed;
 * 5. otherwise it stays, with new citations.
 * A fact that is already superseded is "as-before", unless 1 applies.
 * @param {{fact: FactData, suspected: string|null, correction: {reason: string}|null, pathNow: (path: string) => string|null, stateOf: (path: string) => ManifestPath|null, places: ({path: string, lines: [number, number]}|null)[], commit: string}} input
 * The fact; the rule its statement matches, or null; a correction, or null; each path's name now; each path's state in the new selection, by its name now, null when no rule matches it; where each citation is now, in order; and the later commit.
 * @returns {{kind: "as-before"} | {kind: "stays", citations: FactCitation[]} | {kind: "superseded", cause: string, reason: string}} The decision. A reason names the path and what happened to it, and never holds a suspected secret.
 */
export function decideFact({ fact, suspected, correction, pathNow, stateOf, places, commit }) {
  const superseded = (cause, reason) => ({ kind: "superseded", cause, reason });
  if (suspected) return superseded("withheld", withheldReason(suspected));
  if (fact.superseded) return { kind: "as-before" };
  if (correction) return superseded("corrected", correction.reason);
  for (const { path } of fact.citations) {
    const now = pathNow(path), left = whyLeft(path, now, now === null ? null : stateOf(now));
    if (left) return superseded("path-left", left);
  }
  for (const [index, { path, lines: [first, last] }] of fact.citations.entries()) {
    if (pathNow(path) === null) return superseded("lines-changed", `${displayField(path)} was removed.`);
    if (!places[index]) return superseded("lines-changed", `${displayField(path)} lines ${first}–${last} changed or went.`);
  }
  const citations = places.map(({ path, lines }) => {
    const { evidenceKind, lastChanged } = stateOf(path);
    return { path, commit, lines, evidenceKind, lastChanged };
  });
  return { kind: "stays", citations: citations.sort(inOrder) };
}

/**
 * The current facts that stand in for a superseded one. A replacement that was superseded itself gives way to its own.
 * @param {FactData} fact A superseded fact.
 * @param {Map<string, FactData>} facts Every fact in the extract.
 * @param {Set<string>} [seen] Ids already followed.
 * @returns {string[]} Ids, in order.
 */
export function currentReplacements(fact, facts, seen = new Set([fact.id])) {
  const current = (fact.superseded?.replacements ?? []).filter((id) => facts.has(id) && !seen.has(id)).flatMap((id) => {
    seen.add(id);
    return facts.get(id).superseded ? currentReplacements(facts.get(id), facts, seen) : [id];
  });
  return [...new Set(current)].sort((a, b) => a.slice(1) - b.slice(1));
}

/**
 * Why evidence that rests on a fact has to be looked at again, or null while the fact is current (B35).
 * @param {string} id The fact's id.
 * @param {Map<string, FactData>} facts Every fact in the extract.
 * @returns {ReturnedCause|null} The cause.
 */
export function factCause(id, facts) {
  const fact = facts.get(id);
  if (!fact) return { cause: "lines-changed", fact: id, replacements: [], reason: `${id} is no longer published.`, sourceTerm: null };
  if (!fact.superseded) return null;
  const { cause, reason } = fact.superseded;
  return { cause, fact: id, replacements: currentReplacements(fact, facts), reason, sourceTerm: null };
}

/**
 * Orders returned terms or claims by id, with those that no record holds last.
 * @param {{id: string}} a One.
 * @param {{id: string}} b Another.
 * @returns {number} Negative when a comes first.
 */
export function byReturnedId(a, b) {
  const number = ({ id }) => (/^[tc]-\d+$/.test(id) ? Number(id.slice(2)) : Infinity);
  return number(a) === number(b) ? (a.id < b.id ? -1 : 1) : number(a) - number(b);
}

/** Gives an accepted item its causes, in place of those it had. An item with none does not wait. */
function setCauses(progress, { id, name }, causes) {
  if (causes.length) (progress.returnedForReview ??= {})[id] = { id, name, causes };
  else if (progress.returnedForReview) delete progress.returnedForReview[id];
}

/** Runs a change to a record and says whether it changed, whatever the order of its fields, and which items wait that did not before. */
function reportChange(progress, change) {
  const before = canonicalJson(progress), waited = new Set(Object.keys(progress.returnedForReview ?? {}));
  change();
  return { changed: canonicalJson(progress) !== before, returned: Object.keys(progress.returnedForReview ?? {}).filter((id) => !waited.has(id)).map((id) => ({ id })).sort(byReturnedId).map(({ id }) => id) };
}

/**
 * Carries an extraction record's evidence to the extract as it now is (B34, B35), for the terms of Vocabulary and the claims of Graph. For each accepted item and each citation of a fact: the path and lines become the fact's; reviewedAt and the decision stay. An item that rests on a superseded or missing fact gets an entry in returnedForReview with one cause for each such fact. A missing fact has the cause lines-changed and the reason "<id> is no longer published.". Offered items get new lines only. Running it twice changes nothing.
 * @param {{progress: object, extract: import("./extract-store.mjs").ExtractData}} input An extraction record (changed in place) and the extract.
 * @returns {{changed: boolean, returned: string[]}} Whether anything changed, and the ids that returned now.
 */
export function carryEvidence({ progress, extract: { facts, pageOf, lineRanges } }) {
  const known = ({ fact }) => facts.has(fact) && lineRanges.has(fact);
  const move = ({ supportingPages = [], citations = [], conditions = [] }) => {
    for (const citation of supportingPages.filter(known)) Object.assign(citation, { path: pageOf.get(citation.fact), lines: [...lineRanges.get(citation.fact)] });
    for (const citation of [...citations, ...conditions.flatMap((condition) => condition.citations ?? [])].filter(known)) {
      const [startLine, endLine] = lineRanges.get(citation.fact);
      Object.assign(citation, { path: pageOf.get(citation.fact), startLine, endLine });
    }
  };
  return reportChange(progress, () => {
    Object.values(progress.pendingProposals ?? {}).forEach(move);
    for (const item of Object.values(progress.accepted)) {
      move(item);
      const ids = new Set([...(item.supportingPages ?? []), ...(item.citations ?? [])].flatMap(({ fact }) => fact ?? []));
      const onSource = (progress.returnedForReview?.[item.id]?.causes ?? []).filter(({ fact }) => fact === null);
      setCauses(progress, { id: item.id, name: recordedName(item) }, [...[...ids].flatMap((id) => factCause(id, facts) ?? []), ...onSource]);
    }
  });
}

const CHANGED_IN_SOURCE = {
  dropped: (name) => `The source's own ontology no longer defines ${name}.`,
  redefined: (name) => `The source's own ontology defines ${name} differently now.`,
  clash: (name) => `The source's own ontology defines ${name}, which this group declares itself.`,
};

/** What happened to a reused term: the source dropped it, defines it differently, or neither. */
function reuseChange({ name, accepted }, { terms, earlier, namespace }) {
  if (!terms.has(name)) return "dropped";
  const moved = accepted && (accepted.namespace !== namespace || accepted.definitionHash !== terms.get(name));
  return moved || (earlier && earlier.get(name) !== terms.get(name)) ? "redefined" : null;
}

// A description kept from an earlier export can match a rule that is newer than it (B69).
const withoutSecret = (text) => (text !== null && scanText(text).length ? WITHHELD_NOTICE : text);

/** The entry's cause for a change in the source, with what the source says. What an earlier export found is kept where this one brings nothing newer. */
function sourceCause({ name, change, waiting, descriptions }) {
  if (!change && (!waiting || waiting.change !== "redefined")) return [];
  const kind = change ?? "redefined";
  const current = kind === "dropped" ? null : descriptions?.current.get(name) ?? (waiting?.change === "dropped" ? null : waiting?.current) ?? null;
  const earlier = kind === "clash" ? null : waiting?.earlier ?? descriptions?.earlier.get(name) ?? null;
  return [{ cause: "source-term-changed", fact: null, replacements: [], reason: CHANGED_IN_SOURCE[kind](name), sourceTerm: { name, change: kind, current: withoutSecret(current), earlier: withoutSecret(earlier) } }];
}

/**
 * Returns the terms that a change in the source's ontology affects (B65, ADR 0015), with the cause source-term-changed:
 * - a reused term that the source no longer defines (dropped);
 * - a reused term whose description hash is neither the one it was accepted with nor, when previous is given, unchanged since then (redefined);
 * - a declared term with the name of a term the source defines (clash).
 * A term with no accepted item is keyed "term:<Name>", unless the team has retired the name. An entry that is already there keeps its earlier description, and its current one unless descriptions brings a newer one. One that waits for a clash or a dropped term that is no longer so stops waiting for that.
 * @param {{progress: object, declared: string[], reused: {name: string}[], ontology: import("./repository-manifest.mjs").RepositoryManifest["ontology"], previous: import("./repository-manifest.mjs").RepositoryManifest["ontology"], descriptions: {current: Map<string, string>, earlier: Map<string, string>}|null}} input The Vocabulary record (changed in place), the published vocabulary's declared and reused names, the new and the earlier manifest's ontology, and the descriptions, which only the export can read.
 * @returns {{changed: boolean, returned: string[]}} As for carryEvidence.
 */
export function carrySourceTerms({ progress, declared, reused, ontology, previous, descriptions }) {
  const hashes = (from) => new Map((from?.terms ?? []).map(({ name, definitionHash }) => [name, definitionHash]));
  const source = { terms: hashes(ontology), earlier: previous && hashes(previous), namespace: ontology?.namespace };
  const items = Object.values(progress.accepted), settled = new Set([...items.map(({ canonicalName }) => canonicalName), ...(progress.retiredNames ?? [])]);
  const affected = [
    ...items.map(({ id, canonicalName: name, reuses }) => ({ id, name, change: reuses ? reuseChange({ name, accepted: reuses }, source) : source.terms.has(name) ? "clash" : null })),
    ...declared.filter((name) => !settled.has(name)).map((name) => ({ id: `term:${name}`, name, change: source.terms.has(name) ? "clash" : null })),
    ...reused.filter(({ name }) => !settled.has(name)).map(({ name }) => ({ id: `term:${name}`, name, change: reuseChange({ name }, source) })),
  ];
  return reportChange(progress, () => {
    for (const { id, name, change } of affected) {
      const causes = progress.returnedForReview?.[id]?.causes ?? [];
      const waiting = causes.find(({ sourceTerm }) => sourceTerm)?.sourceTerm ?? null;
      setCauses(progress, { id, name }, [...causes.filter(({ sourceTerm }) => !sourceTerm), ...sourceCause({ name, change, waiting, descriptions })]);
    }
  });
}
