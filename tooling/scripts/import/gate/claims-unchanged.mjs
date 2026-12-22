// The proof that a repository Export pull request changes no published claim (C6, B66, ADR 0014). Reviewers need not
// read the graph files that an export touches, because this compares them. The kit's own check guards the records.
import { canonicalJson } from "../lib/canonical-json.mjs";
import { PROGRESS_FILES } from "../lib/extraction-records.mjs";
import { MANIFEST_TYPE } from "../lib/graph-kit.mjs";
import { EXTRACT_FOLDER } from "../lib/repository-manifest.mjs";
import { displayField } from "../lib/safe-text.mjs";

/** @typedef {import("../graph/writer.mjs").GraphBlock} GraphBlock A block in the kit's parsed form. */
/** @typedef {{claims: GraphBlock[], manifest: GraphBlock[], record: object|null}} PublishedGraph The graph at one commit: the claims file, the file with the manifest block, and the Graph record. */

const EVIDENCE = "kit:GraphEvidence", REFRESH = "kit:GraphRefreshRecord";
const PLACE = ["kit:startLine", "kit:endLine", "kit:blobId"];
const same = (a, b) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
const fromExport = (path) => typeof path === "string" && path.startsWith(`${EXTRACT_FOLDER}/`);
const ofType = (...types) => ({ type }) => types.includes(type);
const valueOf = ({ pairs }, predicate) => pairs.find((pair) => pair.predicate === predicate)?.object;

/** Who a block belongs to, for a message: the claim for an assertion or its evidence, otherwise the block itself. */
function owner(subject) {
  const assertion = /^:assertion-(.+)$/.exec(subject)?.[1], evidence = /^:evidence-(.+)-\d+$/.exec(subject)?.[1];
  if (assertion) return `claim ${displayField(assertion)}`;
  return evidence ? `the evidence of claim ${displayField(evidence)}` : `${displayField(subject)} in the published graph`;
}

/** A block's content in one order, without the predicates named. A subject that appears twice keeps every block, so that none can hide behind another. */
function contents(blocks, without = () => false) {
  const found = new Map();
  for (const { subject, type, pairs } of blocks) {
    const kept = pairs.filter((pair) => !without(pair)).map(({ predicate, object, objectType }) => JSON.stringify([predicate, objectType, object])).sort();
    found.set(subject, [...(found.get(subject) ?? []), JSON.stringify([type, kept])].sort());
  }
  return found;
}

/** Compares two sets of blocks by subject. */
function differences(before, after, changed = (subject) => [`${owner(subject)} changed`]) {
  return [...new Set([...before.keys(), ...after.keys()])].flatMap((subject) => {
    if (!after.has(subject)) return [`${owner(subject)} was removed`];
    if (!before.has(subject)) return [`${owner(subject)} was added`];
    return same(before.get(subject), after.get(subject)) ? [] : changed(subject);
  });
}

function evidenceProblems(base, head, record) {
  const before = base.filter(ofType(EVIDENCE)), after = head.filter(ofType(EVIDENCE));
  const problems = differences(contents(before), contents(after), (subject) => {
    const [was, is] = [before, after].map((blocks) => blocks.find((block) => block.subject === subject));
    const [path, now] = [was, is].map((block) => valueOf(block, "kit:path"));
    if (path !== now) return [`${owner(subject)} changed its path`];
    if (!fromExport(path)) return [`${owner(subject)} changed, although its page is not from the repository export`];
    const inPlace = ({ predicate }) => PLACE.includes(predicate);
    return same(contents([was], inPlace).get(subject), contents(after.filter((block) => block.subject === subject), inPlace).get(subject)) ? [] : [`${owner(subject)} changed more than its lines`];
  });
  // Lines moved by hand would show other words as the claim's evidence, so they have to be the record's.
  const astray = after.filter((block) => fromExport(valueOf(block, "kit:path"))).filter((block) => {
    const [, id, number] = /^:evidence-(.+)-(\d+)$/.exec(block.subject) ?? [];
    const citation = record?.accepted?.[id]?.citations?.[number - 1];
    return citation?.path !== valueOf(block, "kit:path") || citation.startLine !== valueOf(block, "kit:startLine") || citation.endLine !== valueOf(block, "kit:endLine");
  });
  return [...problems, ...astray.map(({ subject }) => `${owner(subject)} is not at the lines that ${PROGRESS_FILES.Graph} gives`)];
}

/** A citation without its lines, when an export may have moved them. */
const placeless = ({ startLine, endLine, ...citation }) => (fromExport(citation.path) ? citation : { ...citation, startLine, endLine });
const withoutLines = ({ citations = [], conditions = [], ...claim }) => ({ ...claim, citations: citations.map(placeless), conditions: conditions.map((condition) => ({ ...condition, citations: (condition.citations ?? []).map(placeless) })) });

function recordProblems(base, head) {
  const before = base?.accepted ?? {}, after = head?.accepted ?? {};
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((id) => {
    const name = `claim ${displayField(id)}`, was = before[id], is = after[id];
    if (!is) return [`the Graph record no longer accepts ${name}`];
    if (!was) return [`the Graph record accepts ${name}, which was not published`];
    if (!same(was.decision, is.decision)) return [`the decision record of ${name} changed`];
    if (same(withoutLines(was), withoutLines(is))) return [];
    const facts = (claim) => (claim.citations ?? []).map(({ fact }) => fact ?? null);
    return [same(facts(was), facts(is)) ? `the Graph record of ${name} changed` : `${name} rests on another fact`];
  });
}

/**
 * Checks that a repository Export pull request changes no published claim (B66). Only where its evidence is found may change:
 * - in the claims file, every block other than evidence and refresh records is the same, and no claim's evidence is added or removed;
 * - an evidence block keeps its path and role, and may change its lines and blob id only when its path is under content/_repository/. Its lines are then those of the Graph record's citation;
 * - in the Graph record, each accepted claim keeps every field but its citations' lines on those pages, and each citation keeps its fact;
 * - no other .ttl file under the graph root changes, apart from the manifest's list of refresh records.
 * The kit's own check guards the records themselves.
 * @param {{base: PublishedGraph, head: PublishedGraph, changedGraphFiles: string[], manifestPath: string, claimsPath: string}} input Parsed blocks and the Graph record at both commits; and the changed .ttl files under the graph root.
 * @returns {string[]} Problems, each naming the claim or the file.
 */
export function checkClaimsUnchanged({ base, head, changedGraphFiles, manifestPath, claimsPath }) {
  const fixed = (blocks) => contents(blocks.filter((block) => !ofType(EVIDENCE, REFRESH)(block)));
  const whole = (blocks) => Object.fromEntries(contents(blocks, ({ predicate }) => predicate === "kit:refreshRecord"));
  const problems = [
    ...differences(fixed(base.claims), fixed(head.claims)),
    ...evidenceProblems(base.claims, head.claims, head.record),
    ...recordProblems(base.record, head.record),
    ...changedGraphFiles.filter((path) => path !== claimsPath && path !== manifestPath).map((path) => `${displayField(path)} changed`),
    ...(same(whole(base.manifest), whole(head.manifest)) && head.manifest.some(ofType(MANIFEST_TYPE)) ? [] : [`${displayField(manifestPath)} changed more than its refresh records`]),
  ];
  return problems.map((problem) => `An export changes no published claim, but ${problem}.`);
}
