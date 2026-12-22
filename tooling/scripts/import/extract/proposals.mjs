// TermProposal validation and offering (C11, B20, B18). Every rule a proposal must meet is checked here,
// not left to the extraction agent: a PascalCase name, a definition, synonyms and cited exported pages,
// with line ranges that stay inside the page and never rest on an unconverted placeholder.
import { resolveFactCitation, resolveFactCitations } from "../lib/fact-evidence.mjs";
import { sourceTermAddress } from "../lib/reused-terms.mjs";
import { allocateId } from "./progress.mjs";

/**
 * @typedef {{path: string, lines?: [number, number], fact?: string, reviewedAt?: string}} Citation A supporting page. For an ExtractPage, fact is the ExtractedFact's id, lines its whole block and reviewedAt the source commit it was read at (ADR 0011).
 * @typedef {object} TermProposalData
 * @property {string} id "t-<n>".
 * @property {string} canonicalName PascalCase name.
 * @property {string} definition Definition; empty for a ReusedTerm, whose only definition is the source's.
 * @property {{namespace: string, definitionHash: string}} [reuses] For a ReusedTerm, the source's namespace and the hash of the definition it was offered on (ADR 0013, ADR 0015).
 * @property {string[]} synonyms Synonyms found, sorted and unique.
 * @property {Citation[]} supportingPages Supporting exported pages and facts, sorted by path, with optional line ranges.
 * @property {{pages: {path: string, placeholders: string[], skippedAttachments: string[]}[]}|null} partialSource Gaps of supporting pages that have any (B18).
 * @property {"offered"|"accepted"} status Review status.
 * @property {string[]} unresolved Ids of open ambiguities affecting it (B55).
 * @property {{ambiguity: string, decision: string}[]} ambiguityResolutions Decisions or deferrals of closed ambiguities, applied on acceptance.
 * @property {{rationale: string, ambiguityResolutions: {ambiguity: string, decision: string}[], limitations: string[], discussion?: string}|null} decision Filled on acceptance.
 */

/** @typedef {import("../lib/repository-manifest.mjs").RepositoryManifest["ontology"]} SourceOntology The source's InternalOntology as the manifest records it: its namespace, and each term's name and definition hash. */

const PASCAL_CASE = /^[A-Z][A-Za-z0-9]*$/;
const noLimit = () => Infinity;

/**
 * Problems with a canonical name, naming the field.
 * @param {unknown} name The name.
 * @returns {string[]} Empty when it is PascalCase.
 */
export function nameProblems(name) {
  return typeof name === "string" && PASCAL_CASE.test(name) ? [] : [`canonicalName must be PascalCase, such as DepotHub (got ${JSON.stringify(name)})`];
}

/**
 * Problems with a definition, naming the field.
 * @param {unknown} definition The definition.
 * @returns {string[]} Empty when it is a non-empty string.
 */
export function definitionProblems(definition) {
  return typeof definition === "string" && definition.trim() ? [] : ["definition is empty"];
}

/**
 * Problems with declaring a name that the source's own ontology defines (B43).
 * @param {unknown} name The name.
 * @param {SourceOntology} ontology The source's ontology, or null.
 * @returns {string[]} Empty when the group may declare it.
 */
export function sourceNameProblems(name, ontology) {
  if (!ontology?.terms.some((term) => term.name === name)) return [];
  return [`canonicalName ${name} is defined by the source's own ontology; propose it with "reuses": true (B43)`];
}

/** Problems with a proposal to reuse a source's term: the source must define it, and it brings no definition of its own (B43). */
function reuseProblems({ canonicalName, reuses, definition }, ontology) {
  const named = nameProblems(canonicalName).length === 0;
  return [
    ...(reuses === true ? [] : ["reuses must be true, or left out"]),
    ...(!named || ontology?.terms.some(({ name }) => name === canonicalName) ? [] : [`canonicalName: the source does not define ${canonicalName}, so it cannot be reused`]),
    ...(definition === undefined || definition === "" ? [] : ["definition must be left out: the source's own ontology keeps the only definition of a reused term"]),
    ...(!named || !ontology || sourceTermAddress({ name: canonicalName, namespace: ontology.namespace }) ? [] : [`canonicalName: the source gives ${canonicalName} an address that cannot be written as Turtle, so it cannot be reused`]),
  ];
}

/**
 * What a proposal records about the source's term it reuses.
 * @param {string} name The term's name.
 * @param {SourceOntology} ontology The source's ontology, or null.
 * @returns {{namespace: string, definitionHash: string}|null} The namespace and definition hash, or null when the source does not define it.
 */
export function reusedFrom(name, ontology) {
  const term = ontology?.terms.find((each) => each.name === name);
  return term ? { namespace: ontology.namespace, definitionHash: term.definitionHash } : null;
}

/**
 * Problems with a list of citations (B20, B18): each must be an exported page, with any line range inside the page and clear of placeholder lines. A citation of an ExtractPage must name or touch a current fact (B8).
 * @param {unknown} pages The citations.
 * @param {Map<string, import("./batches.mjs").PageGaps>} gaps From pageGaps.
 * @param {(path: string) => number} [lineCount] The page's line count; defaults to no limit.
 * @returns {string[]} Problems, each starting "supportingPages".
 */
export function citationProblems(pages, gaps, lineCount = noLimit) {
  if (!Array.isArray(pages) || pages.length === 0) return ["supportingPages needs at least one exported page"];
  const problems = [];
  for (const citation of pages) {
    const path = citation?.path;
    if (typeof path !== "string" || !gaps.has(path)) {
      problems.push(`supportingPages: ${JSON.stringify(path)} is not an exported page`);
      continue;
    }
    const resolved = resolveFactCitation(citation, gaps);
    if ("problem" in resolved) {
      problems.push(`supportingPages: ${resolved.problem}`);
      continue;
    }
    if (citation.lines === undefined || (gaps.get(path).facts && citation.fact !== undefined)) continue;
    const [start, end] = Array.isArray(citation.lines) ? citation.lines : [];
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || start > end) {
      problems.push(`supportingPages: ${path} has an invalid line range ${JSON.stringify(citation.lines)}; use [start, end] with 1 ≤ start ≤ end`);
      continue;
    }
    const last = lineCount(path);
    if (end > last) problems.push(`supportingPages: line ${end} is beyond the last line (${last}) of ${path}`);
    for (const { macro, line } of gaps.get(path).placeholders) {
      if (line >= start && line <= end) problems.push(`supportingPages: ${path} line ${line} holds an unconverted placeholder (${macro}); cite around it`);
    }
  }
  return problems;
}

/**
 * Validates proposal input (B20, B18):
 * - canonicalName matches /^[A-Z][A-Za-z0-9]*$/;
 * - definition is non-empty, unless the proposal reuses a term of the source (reuses: true), which brings none;
 * - a name that the source's own ontology defines can only be reused (B43);
 * - synonyms is an array of strings;
 * - there is at least one supporting page, each an exported page;
 * - a line range is within 1..n with start ≤ end, and touches no placeholder line.
 * @param {{canonicalName: string, definition?: string, reuses?: true, synonyms: string[], supportingPages: Citation[]}} input Proposal fields.
 * @param {Map<string, import("./batches.mjs").PageGaps>} gaps From pageGaps.
 * @param {(path: string) => number} [lineCount] The page's line count, so a range beyond the last line is refused; defaults to no limit.
 * @param {SourceOntology} [ontology] The source's ontology; defaults to none.
 * @returns {string[]} Problems, each naming the field.
 */
export function validateTermProposal(input, gaps, lineCount = noLimit, ontology = null) {
  return [
    ...nameProblems(input?.canonicalName),
    ...(input?.reuses === undefined || input.reuses === false
      ? [...sourceNameProblems(input?.canonicalName, ontology), ...definitionProblems(input?.definition)]
      : reuseProblems(input, ontology)),
    ...(Array.isArray(input?.synonyms) && input.synonyms.every((s) => typeof s === "string") ? [] : ["synonyms must be an array of strings"]),
    ...citationProblems(input?.supportingPages, gaps, lineCount),
  ];
}

/**
 * Sorts strings with the default sort and removes duplicates.
 * @param {string[]} values The strings.
 * @returns {string[]} Sorted and unique.
 */
export function sortedUnique(values) {
  return [...new Set(values)].sort();
}

/**
 * Copies a citation, keeping only its known fields.
 * @param {Citation} citation The citation.
 * @returns {Citation} The copy; fact and reviewedAt are there only for a fact.
 */
export function copyCitation({ path, lines, fact, reviewedAt }) {
  return { path, ...(lines ? { lines: [lines[0], lines[1]] } : {}), ...(fact && reviewedAt ? { fact, reviewedAt } : {}) };
}

/**
 * The citations to store for a proposal: each fact as its whole block, every other page as it was cited.
 * @param {Citation[]} pages Citations that citationProblems accepts.
 * @param {Map<string, import("./batches.mjs").PageGaps>} gaps From pageGaps, with extractPageGaps.
 * @returns {Citation[]} The citations, sorted and unique.
 */
export function storedCitations(pages, gaps) {
  const onlyPages = ({ path, lines }) => ({ path, ...(lines ? { lines } : {}) });
  return sortCitations(resolveFactCitations(pages, gaps).citations.map((each) => (gaps.get(each.path)?.facts ? each : onlyPages(each))));
}

/**
 * Sorts citations by path, then by line range, dropping exact duplicates.
 * @param {Citation[]} pages The citations.
 * @returns {Citation[]} Copies, sorted and unique.
 */
export function sortCitations(pages) {
  const seen = new Set();
  const out = [];
  for (const citation of pages) {
    const copy = copyCitation(citation);
    const key = JSON.stringify(copy);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(copy);
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : (a.lines?.[0] ?? 0) - (b.lines?.[0] ?? 0)));
}

/**
 * The partial-source marking for a set of supporting pages.
 * @param {Citation[]} supportingPages The pages.
 * @param {Map<string, import("./batches.mjs").PageGaps>} gaps From pageGaps.
 * @returns {{pages: {path: string, placeholders: string[], skippedAttachments: string[]}[]}|null} null when no supporting page has gaps.
 */
export function partialSourceFor(supportingPages, gaps) {
  const pages = sortedUnique(supportingPages.map((citation) => citation.path))
    .map((path) => ({ path, gap: gaps.get(path) }))
    .filter(({ gap }) => gap && (gap.placeholders.length || gap.skippedAttachments.length))
    .map(({ path, gap }) => ({ path, placeholders: gap.placeholders.map((p) => p.macro), skippedAttachments: [...gap.skippedAttachments] }));
  return pages.length ? { pages } : null;
}

/** A refusal when the name is already offered or accepted, so a resubmitted file adds no duplicates. */
function duplicateProblems(progress, name) {
  const accepted = Object.values(progress.accepted).find((p) => p.canonicalName === name);
  if (accepted) return [`canonicalName ${name} is already accepted as ${accepted.id}`];
  const pending = Object.values(progress.pendingProposals).find((p) => p.canonicalName === name);
  return pending ? [`canonicalName ${name} is already offered as ${pending.id}`] : [];
}

/**
 * Adds valid proposals to pendingProposals with status "offered" and refuses invalid ones, and any whose name is already offered or accepted.
 * @param {import("./progress.mjs").ExtractionProgressData} progress The record (changed in place).
 * @param {object[]} inputs Proposal inputs.
 * @param {Map<string, import("./batches.mjs").PageGaps>} gaps From pageGaps.
 * @param {(path: string) => number} [lineCount] The page's line count; defaults to no limit.
 * @param {SourceOntology} [ontology] The source's ontology; defaults to none.
 * @returns {{offered: string[], rejected: {canonicalName: string, problems: string[]}[]}} The result.
 */
export function offerProposals(progress, inputs, gaps, lineCount = noLimit, ontology = null) {
  const offered = [];
  const rejected = [];
  for (const input of Array.isArray(inputs) ? inputs : [inputs]) {
    const problems = validateTermProposal(input, gaps, lineCount, ontology);
    if (!problems.length) problems.push(...duplicateProblems(progress, input.canonicalName));
    if (problems.length) {
      rejected.push({ canonicalName: input?.canonicalName, problems });
      continue;
    }
    const id = allocateId(progress, "t");
    const supportingPages = storedCitations(input.supportingPages, gaps);
    progress.pendingProposals[id] = {
      id,
      canonicalName: input.canonicalName,
      definition: input.reuses ? "" : input.definition,
      ...(input.reuses ? { reuses: reusedFrom(input.canonicalName, ontology) } : {}),
      synonyms: sortedUnique(input.synonyms),
      supportingPages,
      partialSource: partialSourceFor(supportingPages, gaps),
      status: "offered",
      unresolved: [],
      ambiguityResolutions: [],
      decision: null,
    };
    offered.push(id);
  }
  return { offered, rejected };
}
