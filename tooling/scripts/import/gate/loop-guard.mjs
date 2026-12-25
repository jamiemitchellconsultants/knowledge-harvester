// tooling/scripts/import/gate/loop-guard.mjs
// The loop guard (C6, B41, ADR 0019): in a division-derived group no term or claim rests on the division extract,
// even when a helper was skipped. It reads only the records, the decisions files and the graph's Turtle files that the
// gate gives it. The graph's files are read because they are what the division receives, whatever the record cites.
import { DECISIONS_FILES } from "../lib/decision-files.mjs";
import { recordedName } from "../lib/extraction-records.mjs";
import { EXTRACT_FOLDER } from "../lib/repository-manifest.mjs";
import { displayField } from "../lib/safe-text.mjs";

const RULE = "division evidence feeds no term or claim (ADR 0019).";
const KIND = { Vocabulary: "term", Graph: "claim" };

/** Whether one citation names the division extract: a path in it, or a fact id, which only an extract has. */
const divisionCitation = ({ path, fact } = {}) => (typeof path === "string" && path.startsWith(`${EXTRACT_FOLDER}/`)) || fact != null;

/** Each cited place, once, as "<path>" or "<path>, fact <id>". */
function places(citations) {
  return [...new Set(citations.filter(divisionCitation).map(({ path, fact }) => [path && displayField(String(path)), fact != null && `fact ${displayField(String(fact))}`].filter(Boolean).join(", ")))];
}

/** Every citation of an item of a record. */
const itemCitations = (item) => [
  ...(item.supportingPages ?? []), ...(item.citations ?? []), ...(item.conditions ?? []).flatMap((condition) => condition?.citations ?? []), ...(item.decision?.evidenceBasis ?? []),
].filter((citation) => citation && typeof citation === "object");

/** What a problem calls an evidence block: the claim it belongs to, where its subject says so. */
function evidenceOwner(subject) {
  const claim = /^:evidence-(.+)-\d+$/.exec(subject)?.[1];
  return claim ? `The evidence of claim ${displayField(claim)}` : `The evidence block ${displayField(String(subject))}`;
}

/**
 * The loop guard (B41, ADR 0019): in a division-derived group, no term or claim may rest on the division extract. It names each pending or accepted term and claim, and each decision in the decisions files, whose supporting pages, citations, conditions' citations or evidence basis name a path in content/_repository/ or carry a fact id.
 * It also names each kit:GraphEvidence block in the graph's Turtle files whose kit:path is in content/_repository/, so that a published claim cannot rest on the extract while its record cites another page.
 * @param {{records: {Vocabulary: object|null, Graph: object|null}, decisions: {Vocabulary: object|null, Graph: object|null}, graphFiles?: {path: string, blocks: import("../graph/writer.mjs").GraphBlock[]}[]}} input The head's ExtractionProgress records and decisions files, each null when absent or unreadable, and the head's graph files as the kit's parser reads them (default none).
 * @returns {string[]} One problem per term, claim or decision, in record order: pending, then accepted, then the decisions file; then one per evidence block, in file order. Empty when nothing cites division evidence.
 */
export function checkLoopGuard({ records, decisions, graphFiles = [] }) {
  const problems = [];
  for (const phase of ["Vocabulary", "Graph"]) {
    const record = records[phase];
    for (const item of record ? [...Object.values(record.pendingProposals ?? {}), ...Object.values(record.accepted ?? {})] : []) {
      const cited = places(itemCitations(item));
      if (cited.length) problems.push(`${phase} ${KIND[phase]} ${displayField(recordedName(item))} (${displayField(String(item.id))}) cites division evidence (${cited.join("; ")}); ${RULE}`);
    }
    for (const decision of Array.isArray(decisions[phase]?.decisions) ? decisions[phase].decisions : []) {
      const cited = places((decision?.evidenceBasis ?? []).filter((citation) => citation && typeof citation === "object"));
      if (!cited.length) continue;
      const name = phase === "Vocabulary" ? displayField(String(decision.term)) : `${displayField(String(decision.statement))} (${displayField(String(decision.claim))})`;
      problems.push(`${DECISIONS_FILES[phase]}: ${KIND[phase]} ${name} cites division evidence (${cited.join("; ")}); ${RULE}`);
    }
  }
  for (const { path: file, blocks } of graphFiles) {
    for (const block of blocks.filter(({ type }) => type === "kit:GraphEvidence")) {
      const cited = places(block.pairs.filter(({ predicate }) => predicate === "kit:path").map(({ object }) => ({ path: object })));
      if (cited.length) problems.push(`${evidenceOwner(block.subject)} in ${displayField(file)} cites division evidence (${cited.join("; ")}); ${RULE}`);
    }
  }
  return problems;
}
