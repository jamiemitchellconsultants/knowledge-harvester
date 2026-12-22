// Join's status (B43, U14): each target division's published import status for this repository, read once when
// asked. The Join sub-issue closes only when every division shows the repository as current; nothing polls.
import { readDivisionCatalog } from "../extract/namespace-check.mjs";
import { createStageReport } from "../lib/stage-report.mjs";

/**
 * Reads each target division's published catalog and this repository's import status (B43). It never waits or polls (U14).
 * @param {{gh: import("../lib/gh.mjs").Gh, repo: string, divisions: string[]}} input Context.
 * @returns {Promise<{division: string, status: string}[]>} Status per division: a catalog importStatus value (current, invalid, not configured, access removed), "not listed", or "unavailable: <reason>".
 */
export async function readJoinStatus({ gh, repo, divisions }) {
  const statuses = [];
  for (const division of divisions) {
    let catalog;
    try {
      catalog = await readDivisionCatalog(gh, division);
    } catch (error) {
      statuses.push({ division, status: `unavailable: ${error.message}` });
      continue;
    }
    const row = (Array.isArray(catalog?.importStatus) ? catalog.importStatus : []).find((r) => r?.source === repo);
    statuses.push({ division, status: typeof row?.status === "string" ? row.status : "not listed" });
  }
  return statuses;
}

/**
 * Closes the Join sub-issue when every division shows "current"; otherwise lists those that do not.
 * @param {{gh: import("../lib/gh.mjs").Gh, repo: string, divisions: string[], joinIssue: number}} input Context.
 * @returns {Promise<{closed: boolean, statuses: {division: string, status: string}[], report: import("../lib/stage-report.mjs").StageReport}>} The result.
 * @throws {import("../lib/exec.mjs").CommandError} When gh cannot close the issue.
 */
export async function completeJoin({ gh, repo, divisions, joinIssue }) {
  const statuses = await readJoinStatus({ gh, repo, divisions });
  const notCurrent = statuses.filter((s) => s.status !== "current");
  if (notCurrent.length || !divisions.length) {
    const report = createStageReport({
      stage: "Join", outcome: "waiting",
      summary: divisions.length
        ? `${notCurrent.length} of ${divisions.length} target divisions do not yet show ${repo} as current.`
        : "confluence-import.json names no target divisions, so Join cannot complete.",
      awaiting: notCurrent.map((s) => `${s.division} shows ${s.status}`),
      nextAction: "Run import-join status again after the division's next sync; ask the division's App owner to run its sync if it is overdue",
      role: "owner team",
    });
    return { closed: false, statuses, report };
  }
  const comment = `Every target division shows ${repo} as current: ${divisions.join(", ")}.`;
  await gh.run(["issue", "close", String(joinIssue), "--repo", repo, "--reason", "completed", "--comment", comment]);
  const report = createStageReport({ stage: "Join", outcome: "succeeded", summary: `${comment} The Join sub-issue #${joinIssue} is closed.` });
  return { closed: true, statuses, report };
}
