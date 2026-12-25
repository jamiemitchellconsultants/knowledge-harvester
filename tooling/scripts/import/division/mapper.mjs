// tooling/scripts/import/division/mapper.mjs
// The fact mapper (C26, ADR 0017): one source entry and the published extract in, what to write out. No I/O, so the
// command can refuse to write anything until every check has passed.
import { ARCHITECTURE_TOPICS, TOPICS_VERSION } from "../lib/architecture-topics.mjs";
import { canonicalJson } from "../lib/canonical-json.mjs";
import { SCANNER_VERSION, findAgentText, scanFileName, scanText } from "../lib/content-scanner.mjs";
import { EVIDENCE_KINDS } from "../lib/evidence-kind.mjs";
import { byFactNumber, listChanges } from "../lib/extract-changes.mjs";
import { PATH_OUTCOMES } from "../lib/repository-manifest.mjs";
import { displayField } from "../lib/safe-text.mjs";
import { GRAPH_DROPPED, emptyReview, shownReason } from "../lib/division-review.mjs";
import { manifestEntries, pathFacts } from "./evidence.mjs";
import { statementOf } from "./wording.mjs";

/**
 * @typedef {object} MapNotes What the pull request and the stage report say besides the extract.
 * @property {{path: string|null, rule: string}[]} leftOut Records left out under B27: an evidence path, or null when the path itself is suspected, and the rule.
 * @property {number} records How many records the projection has for the source, whether or not they gave a fact.
 * @property {number} withoutEvidence Decision records that the projection gives no evidence for (B51). A record whose evidence the owner team excluded is not one of them.
 * @property {number} excludedOnly Records whose every evidence file the owner team excluded, so that they gave no fact (B66).
 * @property {{path: string, roles: string[]}[]} mixedRoles Paths with roles of different kinds (B21).
 * @property {number} hiddenPaths Evidence paths whose own name a secret rule matches, written nowhere.
 * @property {number} agentText Records whose statement holds text addressed to an AI agent (B45).
 * @property {string|null} staleCommit The source commit a stale source's records were read at (B55), or null when the source is not stale.
 */
/**
 * @typedef {object} MappedExport What C26 returns for one source.
 * @property {import("../lib/extract-page.mjs").FactData[]} facts Every fact, in number order.
 * @property {import("../lib/extract-page.mjs").GapData[]} gaps The gaps, in topic order.
 * @property {import("../lib/repository-manifest.mjs").RepositoryManifest} manifest The ExportManifest, with its change list.
 * @property {NodeIndex} nodeIndex The node index.
 * @property {MapNotes} notes What to report.
 * @property {boolean} unchanged True when the extract and node index would be what is published, so only the DivisionPin can change (B35).
 */

const UNCHANGED = "so nothing was written, and any published extract is unchanged.";
const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byCitation = (a, b) => byCodePoint(a.path, b.path) || a.startLine - b.startLine || a.endLine - b.endLine;

/**
 * The text of every gap the export writes (B17, B19): what was examined and what was not. It names the division repository and the source id, and not the division commit, which the DivisionPin records (plan decision), so a re-export at a new division commit with the same records changes no gap.
 * @param {{repository: string, sourceId: string}} pin The divisionEvidence repository and source id.
 * @returns {string} One sentence group.
 */
export function gapText({ repository, sourceId }) {
  return `The records of the source ${sourceId} in the usage projection of the DivisionOntology repository ${repository}, at the commit that the group config's divisionEvidence section names. No file of the source's repository was read directly, and files that the source's knowledge graph does not cite were not examined.`;
}

/**
 * A fact's key (plan decision, ADR 0017): canonical JSON of [statement, [[path, startLine, endLine], ...]] with the triples sorted by path, then lines, and repeated triples dropped. The commit is not in it.
 * @param {string} statement The statement.
 * @param {{path: string, startLine: number, endLine: number}[]} evidence The record's evidence entries that are cited.
 * @returns {string} The key.
 */
export function factKey(statement, evidence) {
  const triples = [...new Map([...evidence].sort(byCitation).map(({ path, startLine, endLine }) => [`${path}\u0000${startLine}\u0000${endLine}`, [path, startLine, endLine]])).values()];
  return canonicalJson([statement, triples]);
}

// Re-exported from lib/division-review.mjs, where the gate reads it too.
export { GRAPH_DROPPED };

/** The reason every published fact gets when the source no longer publishes its usage (B34). */
export const NO_LONGER_PUBLISHED = "The source no longer publishes its usage in the division, so its evidence is withdrawn.";

/** The reason of an evidence file whose only records give a fact the owner team corrected (B64). */
export const CORRECTED_ONLY = "Its only records give a fact that the owner team corrected.";

/**
 * A published fact's key, from its statement and its citations' paths and lines (ADR 0017).
 * @param {import("../lib/extract-page.mjs").FactData} fact The fact.
 * @returns {string} The key, as factKey gives it for the same statement and evidence.
 */
export function keyOfFact({ statement, citations }) {
  return factKey(statement, citations.map(({ path, lines: [startLine, endLine] }) => ({ path, startLine, endLine })));
}

/**
 * Why a published fact whose key no record gives any more is superseded (B33, B50, B66, ADR 0017). The first that applies wins:
 * 1. the owner team excluded a path it cites: path-left, "The owner team excluded <path>: <reason>", or "The owner team excluded <path> and gave no reason.";
 * 2. a path it cites is not listed now: path-left, "<path> is no longer listed for the source in the usage projection.";
 * 3. a path it cites has another blob id than the content id the published manifest records for it: lines-changed, "<path> changed, and the source's knowledge graph no longer makes this assertion at these lines.";
 * 4. otherwise: corrected, with GRAPH_DROPPED.
 * @param {import("../lib/extract-page.mjs").FactData} fact The published fact.
 * @param {{listed: Map<string, {contentId: string}>, publishedPaths: Map<string, {contentId: string|null}>, excluded?: Map<string, string|null>}} paths The evidence files listed now, without hidden or excluded ones; the published manifest's entries; and the recorded reason of each file the owner team excluded (default none); all by path.
 * @returns {{cause: "path-left"|"lines-changed"|"corrected", reason: string, replacements: string[]}} The superseded value, with no replacements yet.
 */
export function goneCause({ citations }, { listed, publishedPaths, excluded = new Map() }) {
  const paths = [...new Set(citations.map(({ path }) => path))];
  const dropped = paths.find((path) => excluded.has(path));
  if (dropped !== undefined) {
    const reason = excluded.get(dropped);
    return { cause: "path-left", reason: `The owner team excluded ${displayField(dropped)}${reason === null ? " and gave no reason." : `: ${reason}`}`, replacements: [] };
  }
  const left = paths.find((path) => !listed.has(path));
  if (left !== undefined) return { cause: "path-left", reason: `${displayField(left)} is no longer listed for the source in the usage projection.`, replacements: [] };
  const changed = paths.find((path) => listed.get(path).contentId !== (publishedPaths.get(path)?.contentId ?? null));
  if (changed !== undefined) return { cause: "lines-changed", reason: `${displayField(changed)} changed, and the source's knowledge graph no longer makes this assertion at these lines.`, replacements: [] };
  return { cause: "corrected", reason: GRAPH_DROPPED, replacements: [] };
}

/**
 * The facts of an export (B24, B26, B31, B33, B50, ADR 0017). Each published fact, in number order:
 * - already superseded: kept as published;
 * - not superseded, and its key is a group's: kept under its id and page, with its citations moved to the source commit and their kinds from the projection (B31);
 * - otherwise: superseded as goneCause says, keeping the citations it was published with (B33, B50).
 * Every group that no published fact kept becomes a new fact, numbered from the published nextFact (1 on a first export) in key order, on the system topic, unconfirmed and unsearched. A fact superseded in this run names as replacements the new facts with its statement (B50).
 * With withdrawn true, every published fact that is not superseded is superseded with path-left and NO_LONGER_PUBLISHED, whatever goneCause would say (B34).
 * A published fact that is not superseded and has a correction is superseded with corrected and that reason, and no replacements, before anything else is decided for it (B64).
 * @param {{groups: Map<string, {statement: string, evidence: import("./projection.mjs").UsageEvidence[]}>, listed: Map<string, {contentId: string, evidenceKind: string}>, commit: string, published: import("../lib/extract-store.mjs").ExtractData|null, withdrawn?: boolean, corrections?: Map<string, {reason: string}>, excluded?: Map<string, string|null>}} input The record groups by key, the evidence files listed now, the source commit, the published extract or null, whether the source no longer publishes its usage (default false), the corrections by fact id with the reason to show, and the excluded paths as goneCause takes them (both default none).
 * @returns {{facts: import("../lib/extract-page.mjs").FactData[], current: {id: string, key: string}[], nextFact: number}} Every fact in number order, the facts that are not superseded with their keys, and the next free number.
 */
export function carryFacts({ groups, listed, commit, published, withdrawn = false, corrections = new Map(), excluded = new Map() }) {
  const citationsOf = (evidence) => evidence.map(({ path, startLine, endLine }) => ({ path, commit, lines: [startLine, endLine], evidenceKind: listed.get(path).evidenceKind, lastChanged: null }));
  const publishedPaths = new Map((published?.manifest.paths ?? []).map((entry) => [entry.path, entry]));
  const facts = [], current = [], kept = new Set(), supersededNow = [];
  for (const fact of [...(published?.facts.values() ?? [])].sort(byFactNumber)) {
    const key = keyOfFact(fact);
    if (fact.superseded) {
      facts.push(structuredClone(fact));
    } else if (corrections.has(fact.id)) {
      facts.push({ ...structuredClone(fact), superseded: { cause: "corrected", reason: corrections.get(fact.id).reason, replacements: [] } });
    } else if (groups.has(key) && !kept.has(key)) {
      kept.add(key);
      facts.push({ ...structuredClone(fact), citations: citationsOf(groups.get(key).evidence) });
      current.push({ id: fact.id, key });
    } else {
      const cause = withdrawn ? { cause: "path-left", reason: NO_LONGER_PUBLISHED, replacements: [] } : goneCause(fact, { listed, publishedPaths, excluded });
      const superseded = { ...structuredClone(fact), superseded: cause };
      facts.push(superseded);
      supersededNow.push(superseded);
    }
  }
  let nextFact = published?.manifest.nextFact ?? 1;
  const added = [];
  for (const key of [...groups.keys()].filter((each) => !kept.has(each)).sort(byCodePoint)) {
    const { statement, evidence } = groups.get(key);
    const fact = { id: `F${nextFact}`, topic: "system", statement, citations: citationsOf(evidence), reference: { names: [], found: null }, confirmation: null, superseded: null };
    nextFact += 1;
    facts.push(fact);
    added.push(fact);
    current.push({ id: fact.id, key });
  }
  for (const fact of supersededNow) fact.superseded.replacements = added.filter(({ statement }) => statement === fact.statement).map(({ id }) => id);
  return { facts, current, nextFact };
}

/** Why a status stops the export (B28, B55), or null when it may go on. A stale source goes on (B55). */
function statusRefusal({ read, pin, published }) {
  const { source } = read;
  if (!source) return `The projection at ${read.commit} does not list the source ${pin.sourceId}, so nothing was published. Ask the division's stewards whether the source is registered or granted.`;
  if (source.status === "unavailable" || source.status === "invalid") return `The division lists the source's graph as ${source.status} (${source.reason}), ${UNCHANGED}`;
  if (source.status === "not-published" && !published) return `The source has not agreed to publish its usage (${source.reason}), so nothing was published. Absence of consent is never shown as an extract with only gaps.`;
  return null;
}

/** The manifest of a division extract (ADR 0017): no rules, no unmatched areas, and the source's url and commit. */
function divisionManifest({ source, paths, nextFact, published, changes }) {
  const having = (outcome) => paths.filter((entry) => entry.outcome === outcome).length;
  const found = new Set(paths.map(({ evidenceKind }) => evidenceKind));
  return {
    schemaVersion: 1,
    source: { url: source.url, revision: source.commit, commit: source.commit, previousCommit: published?.manifest.source.commit ?? null },
    rules: [], versions: { topics: TOPICS_VERSION, scanner: SCANNER_VERSION }, nextFact,
    totals: { matched: paths.length, ...Object.fromEntries(PATH_OUTCOMES.map((outcome) => [outcome, having(outcome)])), unmatched: 0 },
    paths, unmatched: [], evidenceNotFound: EVIDENCE_KINDS.filter((kind) => !found.has(kind)),
    ontology: null, searches: [], disagreements: [], changes,
  };
}

/**
 * The records as fact groups, with what was left out (B26, B27, B51). A group is one key: its statement, its cited evidence, and the records and nodes that give it.
 * @param {import("./projection.mjs").UsageSource} source The source.
 * @returns {{groups: Map<string, {statement: string, evidence: object[], records: string[], nodes: Map<string, string>}>, notes: MapNotes, leftOutPaths: Map<string, string>, hidden: Set<string>}} Groups by key; notes without records, excludedOnly, mixedRoles and staleCommit; the reason for each path whose only records were left out; the evidence paths written nowhere because their names look like secrets.
 */
function groupRecords(source) {
  const nodes = new Map(source.nodes.map((node) => [node.iri, node]));
  const notes = { leftOut: [], withoutEvidence: 0, mixedRoles: [], hiddenPaths: 0, agentText: 0 };
  const hidden = new Set();
  const groups = new Map();
  const leftOutRules = new Map();
  for (const record of source.records) {
    if (!record.evidence.length) {
      notes.withoutEvidence += 1;
      continue;
    }
    const evidence = record.evidence.filter((entry) => {
      if (!scanFileName(entry.path)) return true;
      hidden.add(entry.path);
      return false;
    });
    if (!evidence.length) continue;
    const statement = statementOf(record, nodes);
    const rules = scanText(statement);
    if (rules.length) {
      notes.leftOut.push({ path: evidence[0].path, rule: rules[0] });
      for (const { path } of evidence) leftOutRules.set(path, rules[0]);
      continue;
    }
    if (findAgentText(statement).length) notes.agentText += 1;
    const key = factKey(statement, evidence);
    const group = groups.get(key) ?? { statement, evidence: [...evidence].sort(byCitation), records: [], nodes: new Map() };
    group.records.push(record.id);
    for (const iri of record.type === "decision" ? [record.id] : [record.subject, record.object]) group.nodes.set(iri, nodes.get(iri).kind);
    groups.set(key, group);
  }
  notes.hiddenPaths = hidden.size;
  const leftOutPaths = new Map([...leftOutRules].map(([path, rule]) => [path, `Its only records were left out: a secret was suspected (${rule}).`]));
  return { groups, notes, leftOutPaths, hidden };
}

/**
 * The node index of a set of facts (B14, B26, ADR 0018): for every fact that is not superseded, the ids of the records that give it, in code point order, and every node they name once, as {iri, kind}, in IRI order.
 * @param {{id: string, key: string}[]} facts The current facts with their keys.
 * @param {Map<string, {records: string[], nodes: Map<string, string>}>} groups The record groups by key.
 * @returns {NodeIndex} schemaVersion 1 and the facts by id.
 */
export function nodeIndexOf(facts, groups) {
  const entries = facts.map(({ id, key }) => {
    const { records, nodes } = groups.get(key);
    return [id, {
      records: [...records].sort(byCodePoint),
      nodes: [...nodes].sort(([a], [b]) => byCodePoint(a, b)).map(([iri, kind]) => ({ iri, kind })),
    }];
  });
  return { schemaVersion: 1, facts: Object.fromEntries(entries) };
}

/** The gaps, manifest, change list and node index around a set of facts (B17, B18, B19, B36). A topic has a gap exactly when it has no fact that is not superseded. Each excluded entry is listed with the outcome excluded and its reason (B66), in path order with the rest. */
function finishExport({ pin, source, published, facts, current, nextFact, groups, listed, reasons, notes, excludedEntries = [], excludedPaths = new Map() }) {
  const live = facts.filter(({ superseded }) => !superseded);
  const answered = new Set(live.map(({ topic }) => topic));
  const gaps = ARCHITECTURE_TOPICS.filter(({ id }) => !answered.has(id)).map(({ id }) => ({ topic: id, examined: gapText(pin) }));
  const cited = new Set(live.flatMap(({ citations }) => citations.map(({ path }) => path)));
  const paths = manifestEntries({ paths: listed, cited, reasons });
  for (const [path, { contentId, lines }] of excludedEntries) {
    paths.push({ path, outcome: "excluded", reason: excludedPaths.get(path), contentId, lines, evidenceKind: null, encoding: null, decisionStatus: null, lastChanged: null, renamedFrom: null });
  }
  paths.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const before = published ? { facts: published.facts, gaps: published.gaps } : null;
  const changes = listChanges(before, { facts: new Map(facts.map((fact) => [fact.id, fact])), gaps: new Map(gaps.map((gap) => [gap.topic, gap])) });
  const same = (a, b) => canonicalJson(a) === canonicalJson(b);
  const unchanged = Boolean(published) && !changes.length && source.commit === published.manifest.source.commit
    && same(facts, [...published.facts.values()].sort(byFactNumber)) && same(paths, published.manifest.paths);
  return { facts, gaps, manifest: divisionManifest({ source, paths, nextFact, published, changes }), nodeIndex: nodeIndexOf(current, groups), notes, unchanged };
}

/**
 * Turns the named source's entry, and the published extract, into what the export writes (C26, ADR 0017). It has no I/O.
 * Statuses as before (B18, B28, B55). Records are grouped as before (B13, B19, B22, B24, B25, B26, B27, B51), and carryFacts numbers them against the published extract (B31, B33, B50). A topic has a gap exactly when it has no fact that is not superseded (B17, B18). The change list is listChanges against the published extract, and source.previousCommit is its commit (B36).
 * A published extract from another source repository is refused (B56, B3). notes.mixedRoles names only files that the manifest lists as evidence, so never an excluded one or one whose name is written nowhere.
 * The owner team's corrections are applied (B64): a record group whose key a correction records gives no fact, and the corrected fact is superseded with the recorded reason, or NO_REASON. Confirmations are applied (B61): a current fact whose id and key a confirmation records has its confirmation set to the recorded link; a confirmation whose fact is superseded, or whose key no longer matches, is kept in the review record and applied to nothing. Exclusions are applied (B66): an excluded path is dropped from every record's evidence before records are grouped, so a record citing only excluded paths gives no fact, and is counted in notes.excludedOnly, and one citing others too gives its fact from those alone; a published fact that cites an excluded path is superseded path-left, and says that the owner team excluded it; and the manifest lists each excluded path that the projection lists with the outcome excluded, its reason or NO_REASON, the projection's content identity and line count, and no EvidenceKind or encoding.
 * @param {{pin: {repository: string, sourceId: string}, read: ReadProjection, published: import("../lib/extract-store.mjs").ExtractData|null, review?: import("../lib/division-review.mjs").DivisionReview}} input The pin's repository and source id, what the reader returned, the extract on the default branch or null, and the owner team's review record (default empty).
 * @returns {MappedExport | {refused: string}} What to write, or why nothing may be.
 */
export function mapSource({ pin, read, published, review = emptyReview() }) {
  const refused = statusRefusal({ read, pin, published });
  if (refused) return { refused };
  if (published && read.source.url !== published.manifest.source.url) {
    // Both addresses are another repository's text, so their terminal controls are made visible.
    return { refused: `The source id ${pin.sourceId} names the source repository ${displayField(read.source.url)}, but this group's extract holds evidence from ${displayField(published.manifest.source.url)}. An extract holds one source repository's evidence, so this system's evidence goes in a new group. Nothing was written.` };
  }
  const { source } = read;
  const kinds = pathFacts(source);
  if (kinds.refused) return { refused: kinds.refused };
  // An excluded file is evidence for nothing (B66): records are grouped as if they did not cite it.
  const excluded = new Map(review.exclusions.map(({ path, reason }) => [path, reason]));
  const excludedPaths = new Map(review.exclusions.map(({ path, reason }) => [path, shownReason(reason)]));
  // A record that cites only excluded files is counted as that, and never as a record without evidence (B51).
  const excludedOnly = ({ evidence }) => evidence.length > 0 && evidence.every(({ path }) => excludedPaths.has(path));
  const records = source.records.filter((record) => !excludedOnly(record))
    .map((record) => ({ ...record, evidence: record.evidence.filter(({ path }) => !excludedPaths.has(path)) }));
  const { groups, notes, leftOutPaths, hidden } = groupRecords({ ...source, records });
  const reasons = new Map(leftOutPaths);
  for (const { key } of review.corrections) {
    for (const { path } of groups.get(key)?.evidence ?? []) if (!reasons.has(path)) reasons.set(path, CORRECTED_ONLY);
    groups.delete(key);
  }
  const corrections = new Map(review.corrections.map(({ factId, reason }) => [factId, { reason: shownReason(reason) }]));
  const listedAll = new Map([...kinds.paths].filter(([path]) => !hidden.has(path)));
  const listed = new Map([...listedAll].filter(([path]) => !excludedPaths.has(path)));
  const excludedEntries = [...listedAll].filter(([path]) => excludedPaths.has(path));
  const carried = carryFacts({ groups, listed, commit: source.commit, published, withdrawn: source.status === "not-published", corrections, excluded });
  // A confirmation applies only to the fact it was made for, while its evidence is unchanged (B61).
  const confirmed = new Map(review.confirmations.map(({ factId, key, record }) => [factId, { key, record }]));
  for (const fact of carried.facts) {
    const confirmation = confirmed.get(fact.id);
    if (confirmation && !fact.superseded && keyOfFact(fact) === confirmation.key) fact.confirmation = confirmation.record;
  }
  const { facts, current, nextFact } = carried;
  return finishExport({
    pin, source, published, facts, current, nextFact, groups, listed, reasons, excludedEntries, excludedPaths,
    notes: { ...notes, records: source.records.length, excludedOnly: source.records.filter(excludedOnly).length, mixedRoles: kinds.mixedRoles.filter(({ path }) => listed.has(path)), staleCommit: source.stale ? source.commit : null },
  });
}
