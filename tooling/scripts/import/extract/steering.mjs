// Owner-team steering of offered TermProposals (C11, B21, B55): merge, split, rename, drop, set the supporting
// pages, and accept. Each operation runs on a copy of the record, so a refusal leaves it unchanged.
import { resolveFactCitations } from "../lib/fact-evidence.mjs";
import { allocateId } from "./progress.mjs";
import { citationProblems, definitionProblems, nameProblems, partialSourceFor, reusedFrom, sortCitations, sortedUnique, sourceNameProblems, storedCitations } from "./proposals.mjs";

/** Thrown inside an operation to refuse it; caught by applySteering. */
class Refusal extends Error {}
const refuse = (reason) => { throw new Refusal(reason); };

/** The offered proposal with this id, or a refusal. */
function offered(work, id) {
  return work.pendingProposals[id] ?? refuse(`${id} is not an offered proposal`);
}

/** The offered proposal with this id, when its words are the group's own to change, or a refusal: a reused term is the source's (B43). */
function ownWords(work, id, change) {
  const proposal = offered(work, id);
  if (proposal.reuses) refuse(`${id} reuses the source's term ${proposal.canonicalName}, which cannot be ${change} here; drop it, or accept it as it is`);
  return proposal;
}

/** Refuses when a name or definition is invalid, or the source's own ontology defines the name. */
function checkNameAndDefinition(name, definition, ontology) {
  const problems = [...nameProblems(name), ...sourceNameProblems(name, ontology), ...(definition === undefined ? [] : definitionProblems(definition))];
  if (problems.length) refuse(problems.join("; "));
}

/** Moves a proposal to dropped with a reason. */
function dropInto(work, id, reason) {
  const proposal = work.pendingProposals[id];
  delete work.pendingProposals[id];
  work.dropped[id] = { ...proposal, reason };
}

/** The proposal's citations, with each fact's present lines, or a refusal when one is no longer a current fact (B8). */
function currentEvidence({ id, supportingPages }, gaps) {
  const { citations, problems } = resolveFactCitations(supportingPages, gaps);
  if (problems.length) refuse(`${id} rests on evidence that does not stand: ${problems.join("; ")}. Give it current evidence with set-pages, or drop it`);
  return sortCitations(citations);
}

/**
 * The known gaps of the supporting pages, one line each, for an accepted term's limitations.
 * @param {import("./proposals.mjs").Citation[]} supportingPages The pages.
 * @param {Map<string, import("./batches.mjs").PageGaps>} gaps From pageGaps.
 * @returns {string[]} The limitations.
 */
export function limitationsFor(supportingPages, gaps) {
  const lines = [];
  for (const path of sortedUnique(supportingPages.map((c) => c.path))) {
    const gap = gaps.get(path);
    if (!gap) continue;
    for (const { macro, line } of gap.placeholders) lines.push(`${path}: unconverted ${macro} at line ${line}`);
    for (const filename of gap.skippedAttachments) lines.push(`${path}: attachment ${filename} kept in Confluence`);
  }
  return lines;
}

const OPERATIONS = {
  merge(work, op, gaps, _lineCount, ontology) {
    const ids = Array.isArray(op.ids) ? op.ids : [];
    if (ids.length < 2) refuse("merge needs at least two proposal ids");
    const sources = ids.map((id) => ownWords(work, id, "merged"));
    checkNameAndDefinition(op.into?.canonicalName, op.into?.definition, ontology);
    const name = op.into.canonicalName;
    const id = allocateId(work, "t");
    const supportingPages = sortCitations(sources.flatMap((p) => p.supportingPages));
    work.pendingProposals[id] = {
      id,
      canonicalName: name,
      definition: op.into.definition,
      synonyms: sortedUnique(sources.flatMap((p) => [...p.synonyms, p.canonicalName])).filter((s) => s !== name),
      supportingPages,
      partialSource: partialSourceFor(supportingPages, gaps),
      status: "offered",
      unresolved: sortedUnique(sources.flatMap((p) => p.unresolved ?? [])),
      ambiguityResolutions: sources.flatMap((p) => p.ambiguityResolutions ?? []),
      decision: null,
    };
    for (const source of ids) dropInto(work, source, `merged into ${id}`);
    return [id];
  },

  split(work, op, gaps, _lineCount, ontology) {
    const original = ownWords(work, op.id, "split");
    const parts = Array.isArray(op.into) ? op.into : [];
    if (parts.length < 2) refuse("split needs at least two parts");
    const originalPaths = new Set(original.supportingPages.map((c) => c.path));
    for (const part of parts) {
      checkNameAndDefinition(part?.canonicalName, part?.definition, ontology);
      const paths = Array.isArray(part.supportingPages) ? part.supportingPages : [];
      const fromOriginal = paths.filter((path) => originalPaths.has(path));
      if (fromOriginal.length === 0) refuse(`${part.canonicalName} would have no supporting page from ${op.id}`);
      const outside = paths.find((path) => !originalPaths.has(path));
      if (outside) refuse(`${part.canonicalName} cites ${outside}, which is not a supporting page of ${op.id}`);
    }
    const created = parts.map((part) => {
      const id = allocateId(work, "t");
      const keep = new Set(part.supportingPages);
      const supportingPages = sortCitations(original.supportingPages.filter((c) => keep.has(c.path)));
      work.pendingProposals[id] = {
        id,
        canonicalName: part.canonicalName,
        definition: part.definition,
        synonyms: [],
        supportingPages,
        partialSource: partialSourceFor(supportingPages, gaps),
        status: "offered",
        unresolved: [...(original.unresolved ?? [])],
        ambiguityResolutions: [...(original.ambiguityResolutions ?? [])],
        decision: null,
      };
      return id;
    });
    dropInto(work, op.id, `split into ${created.join(", ")}`);
    return created;
  },

  rename(work, op, _gaps, _lineCount, ontology) {
    const proposal = ownWords(work, op.id, "renamed");
    checkNameAndDefinition(op.canonicalName, undefined, ontology);
    proposal.synonyms = sortedUnique([...proposal.synonyms, proposal.canonicalName]).filter((s) => s !== op.canonicalName);
    proposal.canonicalName = op.canonicalName;
    return [op.id];
  },

  drop(work, op) {
    offered(work, op.id);
    if (typeof op.reason !== "string" || !op.reason.trim()) refuse("drop needs a reason");
    dropInto(work, op.id, op.reason);
    return [op.id];
  },

  "set-pages"(work, op, gaps, lineCount) {
    const proposal = offered(work, op.id);
    if (!Array.isArray(op.supportingPages) || op.supportingPages.length === 0) refuse(`${op.id} would have no supporting page`);
    const problems = citationProblems(op.supportingPages, gaps, lineCount);
    if (problems.length) refuse(problems.join("; "));
    proposal.supportingPages = storedCitations(op.supportingPages, gaps);
    proposal.partialSource = partialSourceFor(proposal.supportingPages, gaps);
    return [op.id];
  },

  accept(work, op, gaps, _lineCount, ontology) {
    const proposal = offered(work, op.id);
    const open = proposal.unresolved ?? [];
    if (open.length) refuse(`${op.id} has open ambiguity ${open.join(", ")}; decide or defer it before accepting`);
    if (typeof op.rationale !== "string" || !op.rationale.trim()) refuse("accept needs a rationale");
    if (op.discussion !== undefined && (typeof op.discussion !== "string" || !op.discussion.trim())) refuse("accept's discussion, when given, must be a link to the pull request comment");
    const reuses = proposal.reuses ? reusedFrom(proposal.canonicalName, ontology) : null;
    if (proposal.reuses && !reuses) refuse(`${op.id} reuses ${proposal.canonicalName}, but the source does not define ${proposal.canonicalName}; drop it`);
    const [clash] = proposal.reuses ? [] : sourceNameProblems(proposal.canonicalName, ontology);
    if (clash) refuse(`${op.id}: ${clash}`);
    const supportingPages = currentEvidence(proposal, gaps);
    delete work.pendingProposals[op.id];
    work.accepted[op.id] = {
      ...proposal,
      ...(reuses ? { reuses } : {}),
      supportingPages,
      partialSource: partialSourceFor(supportingPages, gaps),
      status: "accepted",
      decision: {
        rationale: op.rationale,
        ambiguityResolutions: [...(proposal.ambiguityResolutions ?? [])],
        limitations: limitationsFor(supportingPages, gaps),
        ...(op.discussion !== undefined ? { discussion: op.discussion } : {}),
      },
    };
    return [op.id];
  },
};

/**
 * Applies one steering operation from the owner team (B21). A refusal changes nothing.
 * Operations:
 * - {op: "merge", ids: string[], into: {canonicalName, definition}}: the new term keeps every supporting page and synonym, and the old names other than the new canonical name become synonyms;
 * - {op: "split", id, into: {canonicalName, definition, supportingPages: string[]}[]}: each part needs at least one of the original's pages;
 * - {op: "rename", id, canonicalName}: the old name becomes a synonym;
 * - {op: "drop", id, reason};
 * - {op: "set-pages", id, supportingPages: Citation[]};
 * - {op: "accept", id, rationale, discussion?}: refused while unresolved is not empty, while a fact it rests on is not current, or while the source's own ontology does not agree with it; discussion links the pull request comment used as part of the decision (B53).
 * A proposal that reuses a term of the source cannot be merged, split or renamed, and no operation may give a proposal a name that the source defines (B43).
 * Merged-away, split-away and dropped proposals move to progress.dropped with a reason.
 * @param {import("./progress.mjs").ExtractionProgressData} progress The record (changed in place unless refused).
 * @param {object} op The operation.
 * @param {Map<string, import("./batches.mjs").PageGaps>} gaps From pageGaps.
 * @param {(path: string) => number} [lineCount] The page's line count, for set-pages citations; defaults to no limit.
 * @param {import("./proposals.mjs").SourceOntology} [ontology] The source's ontology; defaults to none.
 * @returns {{changed: string[]} | {refused: string}} The ids created or changed, or why it was refused.
 */
export function applySteering(progress, op, gaps, lineCount = () => Infinity, ontology = null) {
  const operation = Object.hasOwn(OPERATIONS, op?.op) ? OPERATIONS[op.op] : null;
  if (!operation) return { refused: `unknown steering operation ${JSON.stringify(op?.op)}; use merge, split, rename, drop, set-pages or accept` };
  const work = structuredClone(progress);
  let changed;
  try {
    changed = operation(work, op, gaps, lineCount, ontology);
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
  for (const key of Object.keys(progress)) delete progress[key];
  Object.assign(progress, work);
  return { changed };
}
