// ExtractedFacts as evidence for terms (C20, B8, ADR 0011): a citation of an ExtractPage always names whole facts, so
// that the source citation is never left out.
import { EXTRACT_FOLDER } from "./repository-manifest.mjs";
import { displayField } from "./safe-text.mjs";

/** @typedef {import("./extract-store.mjs").ExtractData} ExtractData Everything in content/_repository/ at one revision. */
/**
 * @typedef {{placeholders: [], skippedAttachments: [], facts: Map<string, {lines: [number, number], commit: string, superseded: boolean, statement: string}>}} ExtractPageGaps
 * An ExtractPage in the map that pageGaps returns: like an exported page with no gaps, plus its facts. commit is the source commit the fact is cited at.
 */
/** @typedef {{path: string, lines?: [number, number], fact?: string, reviewedAt?: string}} EvidenceCitation A page that supports a term: with a fact's id and the source commit it was reviewed at when the page is an ExtractPage. */

const inExtract = (path) => typeof path === "string" && path.startsWith(`${EXTRACT_FOLDER}/`);

/**
 * The entries for every ExtractPage that holds a fact.
 * @param {ExtractData|null} extract The extract, or null.
 * @returns {Map<string, ExtractPageGaps>} Page path to entry; empty for null.
 */
export function extractPageGaps(extract) {
  const pages = new Map();
  for (const [id, { statement, superseded, citations }] of extract?.facts ?? []) {
    const path = extract.pageOf.get(id);
    if (!pages.has(path)) pages.set(path, { placeholders: [], skippedAttachments: [], facts: new Map() });
    pages.get(path).facts.set(id, { lines: extract.lineRanges.get(id), commit: citations[0].commit, superseded: superseded !== null, statement });
  }
  return pages;
}

/**
 * Turns a citation of an ExtractPage into one citation for each whole fact it touches (ADR 0011). A citation of any other page is returned unchanged.
 * @param {EvidenceCitation} citation The page with a fact's id or a line range. A fact's id decides when both are given.
 * @param {Map<string, object>} gaps Page path to entry.
 * @returns {{citations: {path: string, lines: [number, number], fact: string, reviewedAt: string}[]} | {problem: string}} The citations, with the source commit they are read at; or why not: no such fact on the page, a superseded fact, or lines that state no fact.
 */
export function resolveFactCitation(citation, gaps) {
  const { path, lines, fact } = citation ?? {};
  const facts = gaps.get(path)?.facts;
  if (!facts) {
    if (inExtract(path)) return { problem: `${path} states no fact, and a gap is never evidence` };
    // Where there is no repository export, a field called fact means nothing and is left alone (Q8).
    if (fact !== undefined && [...gaps.values()].some((page) => page.facts)) return { problem: `${path} states no facts; cite its lines` };
    return { citations: [citation] };
  }
  let touched;
  if (fact !== undefined) {
    if (!facts.has(fact)) return { problem: `${typeof fact === "string" ? fact : JSON.stringify(fact)} is not on ${path}` };
    touched = [fact];
  } else {
    if (lines === undefined) return { problem: `${path} lists several facts; name a fact, such as { "path": "${path}", "fact": "${facts.keys().next().value}" }` };
    const [start, end] = Array.isArray(lines) ? lines : [];
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || start > end) {
      return { problem: `${path} has an invalid line range ${JSON.stringify(lines)}; use [start, end] with 1 ≤ start ≤ end` };
    }
    touched = [...facts].filter(([, { lines: [first, last] }]) => first <= end && last >= start).map(([id]) => id);
    if (!touched.length) return { problem: `${path} lines ${start}–${end} state no fact` };
  }
  const old = touched.find((id) => facts.get(id).superseded);
  if (old) return { problem: `${path}: ${old} is superseded, so it is no longer evidence` };
  return {
    citations: touched.map((id) => {
      const { lines: [first, last], commit } = facts.get(id);
      return { path, lines: [first, last], fact: id, reviewedAt: commit };
    }),
  };
}

/**
 * Resolves a list of citations, keeping their order and naming a fact once.
 * @param {EvidenceCitation[]} citations The citations.
 * @param {Map<string, object>} gaps Page path to entry.
 * @returns {{citations: EvidenceCitation[], problems: string[]}} The resolved citations, and why any other could not be resolved.
 */
export function resolveFactCitations(citations, gaps) {
  const resolved = [], problems = [], seen = new Set();
  for (const citation of citations) {
    const result = resolveFactCitation(citation, gaps);
    if ("problem" in result) {
      problems.push(result.problem);
      continue;
    }
    for (const each of result.citations) {
      const fact = gaps.get(each?.path)?.facts ? each.fact : null;
      if (fact !== null && seen.has(fact)) continue;
      if (fact !== null) seen.add(fact);
      resolved.push(each);
    }
  }
  return { citations: resolved, problems };
}

/**
 * Where the facts that a claim rests on come from, in words (B23).
 * @param {{fact?: string}[]} citations The claim's citations.
 * @param {ExtractData|null} extract The extract.
 * @returns {{fact: string, sources: string[]}[]} Each fact with its citations as "<path>@<commit> lines <a>–<b>"; nothing for an exported page.
 */
export function factSources(citations, extract) {
  return citations.filter(({ fact }) => extract?.facts.has(fact)).map(({ fact }) => ({
    fact, sources: extract.facts.get(fact).citations.map(({ path, commit, lines: [first, last] }) => `${displayField(path)}@${commit} lines ${first}–${last}`),
  }));
}
