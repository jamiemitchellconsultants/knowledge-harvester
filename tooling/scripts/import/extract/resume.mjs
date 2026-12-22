// The resume summary (C11, B22, B52, B61): what a new extraction session needs to carry on from the saved
// ExtractionProgress, with open questions and ambiguities first so nothing waiting on the team is missed.
import { recordedName } from "../lib/extraction-records.mjs";

/** Compares ids such as "t-2" and "t-10" by prefix, then by number. */
function byId(a, b) {
  const [pa, na] = a.id.split("-");
  const [pb, nb] = b.id.split("-");
  return pa === pb ? Number(na) - Number(nb) : pa < pb ? -1 : 1;
}

/**
 * What a new session needs to carry on (B22, B29, B52, B61); a graph claim is named "<subject> <relationship> <object>": pages done, accepted terms, offered proposals with their evidence and status, open questions with their recorded context, and open ambiguities.
 * @param {import("./progress.mjs").ExtractionProgressData} progress The record.
 * @param {number} totalPages The pages that the session covers.
 * @param {number} [pagesDone] How many of them are done; defaults to the exported pages in the record.
 * @returns {{pagesDone: number, totalPages: number, accepted: {id: string, name: string}[], pending: object[], openQuestions: object[], openAmbiguities: object[], returned?: object[]}} The summary; returned holds the terms or claims that wait for review again (B36), and is there only when one does; pending, openQuestions and openAmbiguities are the full records sorted by id.
 */
export function resumeSummary(progress, totalPages, pagesDone = progress.pagesDone.length) {
  const returned = Object.values(progress.returnedForReview ?? {}).sort(byId);
  return {
    ...(returned.length ? { returned } : {}),
    pagesDone,
    totalPages,
    accepted: Object.values(progress.accepted).sort(byId).map((record) => ({ id: record.id, name: recordedName(record) })),
    pending: Object.values(progress.pendingProposals).sort(byId),
    openQuestions: Object.values(progress.openQuestions).sort(byId),
    openAmbiguities: Object.values(progress.ambiguities).filter((a) => a.status === "open").sort(byId),
  };
}

/** A Markdown section with a "None." line when it has no items. */
const section = (title, lines) => `### ${title}\n\n${lines.length ? lines.join("\n") : "None."}`;

/**
 * Renders the summary as Markdown for the Copilot chat.
 * @param {ReturnType<typeof resumeSummary>} summary The summary.
 * @returns {string} Markdown with "## Resume", progress line, then "Returned for review" when one waits again, and the sections "Open questions", "Open ambiguities", "Awaiting review" and "Accepted".
 */
export function formatResume(summary) {
  const affects = (ids) => (ids?.length ? ` (affects ${ids.join(", ")})` : "");
  const pending = (p) => {
    const notes = [];
    if (p.unresolved?.length) notes.push(`unresolved: ${p.unresolved.join(", ")}`);
    if (p.partialSource) notes.push("partial source");
    if (p.status === "held") notes.push("held");
    return `- ${p.id} ${recordedName(p)}${notes.length ? ` (${notes.join("; ")})` : ""}`;
  };
  return [
    "## Resume",
    `${summary.pagesDone} of ${summary.totalPages} pages done.`,
    ...(summary.returned ? [section("Returned for review", summary.returned.map(({ id, name, causes }) => `- ${id} ${name}: ${causes.map(({ reason }) => reason).join(" ")}`))] : []),
    section("Open questions", summary.openQuestions.map((q) => `- ${q.id}: ${q.question}${affects(q.affects)}`)),
    section("Open ambiguities", summary.openAmbiguities.map((a) => `- ${a.id}: ${a.term ?? a.summary}${affects(a.affects)}`)),
    section("Awaiting review", summary.pending.map(pending)),
    section("Accepted", summary.accepted.map((t) => `- ${t.id} ${t.name}`)),
  ].join("\n\n") + "\n";
}
