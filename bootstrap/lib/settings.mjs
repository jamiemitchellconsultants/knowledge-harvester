// The GitHub settings bootstrap applies, shown first and applied only after the operator's explicit yes (B35).
import { createStageReport } from "../../tooling/scripts/import/lib/stage-report.mjs";
import { isNotFound } from "../../tooling/scripts/import/lib/gh.mjs";

/** The labels the import uses. */
export const IMPORT_LABELS = [
  { name: "import-phase", color: "5319e7", description: "A sub-issue for one import phase" },
  { name: "count-acknowledged", color: "fbca04", description: "The Export pull request explains a page count difference" },
  { name: "gate-override", color: "b60205", description: "Opens the import gate's phase order early; give the reason in the Narrative sections" },
];
/** The required check the import gate publishes. */
export const IMPORT_GATE_CHECK = "import-gate";

/** The pull request review rules on the protected branch: one code-owner approval, dismissed by any new push (B48, ADR 0002). */
const REVIEW_RULES = { require_code_owner_reviews: true, required_approving_review_count: 1, dismiss_stale_reviews: true };

/**
 * @typedef {object} SettingChange
 * @property {string} id Stable id, such as "label:import-phase", "merge-methods" or "branch-protection".
 * @property {string} description What will change, in one line.
 * @property {(gh: import("../../tooling/scripts/import/lib/gh.mjs").Gh) => Promise<void>} apply Applies the change.
 */

/**
 * Lists the GitHub settings bootstrap applies (B35):
 * - the three labels;
 * - rebase merges disallowed;
 * - branch protection on the default branch, requiring IMPORT_GATE_CHECK and one code-owner approval, with stale approvals dismissed on every push (B48, ADR 0002);
 * - write access for the owner team, without which its members' approvals do not count as code-owner reviews.
 * @param {{defaultBranch: string, ownerTeam: string}} options The protected branch and the owner team ("org/team-slug").
 * @returns {SettingChange[]} The changes, in that order.
 * @throws {Error} When ownerTeam is not "org/team-slug".
 */
export function planSettings({ defaultBranch, ownerTeam }) {
  const [org, slug] = String(ownerTeam ?? "").split("/");
  if (!org || !slug) throw new Error(`settings needs the owner team as org/team-slug (got ${JSON.stringify(ownerTeam)})`);
  const protection = (gh) => gh.repoPath(`/branches/${defaultBranch}/protection`);
  return [
    ...IMPORT_LABELS.map((label) => ({
      id: `label:${label.name}`,
      description: `Create label ${label.name} (${label.description})`,
      apply: async (gh) => {
        try {
          await gh.api(gh.repoPath("/labels"), { method: "POST", body: label });
        } catch (error) {
          // A label that already exists (HTTP 422) is already applied, so running settings again recovers a partial run (B63).
          if (!String(error.stderr ?? "").includes("HTTP 422")) throw error;
        }
      },
    })),
    {
      id: "merge-methods",
      description: "Disallow rebase merges, so every merge commit names its pull request",
      apply: async (gh) => { await gh.api(gh.repoPath(""), { method: "PATCH", body: { allow_rebase_merge: false } }); },
    },
    {
      id: "branch-protection",
      description: `Protect ${defaultBranch}: require the ${IMPORT_GATE_CHECK} check and one code-owner approval on ${defaultBranch}, and dismiss stale approvals on every push`,
      apply: async (gh) => {
        let exists = true;
        try {
          await gh.api(protection(gh));
        } catch (error) {
          if (!isNotFound(error)) throw error;
          exists = false;
        }
        if (!exists) {
          await gh.api(protection(gh), {
            method: "PUT",
            body: {
              required_status_checks: { strict: false, contexts: [IMPORT_GATE_CHECK] },
              enforce_admins: false,
              required_pull_request_reviews: REVIEW_RULES,
              restrictions: null,
            },
          });
          return;
        }
        await gh.api(`${protection(gh)}/required_status_checks/contexts`, { method: "POST", body: { contexts: [IMPORT_GATE_CHECK] } });
        await gh.api(`${protection(gh)}/required_pull_request_reviews`, { method: "PATCH", body: REVIEW_RULES });
      },
    },
    {
      id: "team-access",
      description: `Give the owner team ${ownerTeam} write access, so its members' approvals count as code-owner reviews`,
      apply: async (gh) => { await gh.api(`orgs/${org}/teams/${slug}/repos/${gh.repo}`, { method: "PUT", body: { permission: "push" } }); },
    },
  ];
}

/**
 * Renders the plan as "- <description>" lines.
 * @param {SettingChange[]} plan The plan.
 * @returns {string} The lines joined by newlines.
 */
export function formatPlan(plan) {
  return plan.map((change) => `- ${change.description}`).join("\n");
}

/**
 * Shows the plan and applies it only after an explicit yes (B35).
 * Stops at the first failure.
 * @param {{gh: import("../../tooling/scripts/import/lib/gh.mjs").Gh, plan: SettingChange[], confirm: (planText: string) => Promise<boolean>}} options The wrapper, the plan and the confirmation prompt.
 * @returns {Promise<{applied: string[], remaining: string[], report: import("../../tooling/scripts/import/lib/stage-report.mjs").StageReport}>} Ids applied, and descriptions still to apply.
 */
export async function applySettings({ gh, plan, confirm }) {
  const nextAction = "Run settings again and answer yes, or apply the listed settings by hand (runbook: Bootstrap recovery)";
  if (!(await confirm(formatPlan(plan)))) {
    const remaining = plan.map((change) => change.description);
    return {
      applied: [],
      remaining,
      report: createStageReport({ stage: "Bootstrap settings", outcome: "incomplete", summary: "GitHub settings were not changed.", awaiting: remaining, nextAction, role: "operator" }),
    };
  }
  const applied = [];
  for (const [index, change] of plan.entries()) {
    try {
      await change.apply(gh);
      applied.push(change.id);
    } catch (error) {
      const remaining = plan.slice(index).map((item) => item.description);
      return {
        applied,
        remaining,
        report: createStageReport({
          stage: "Bootstrap settings",
          outcome: "incomplete",
          summary: `Applied ${applied.length} of ${plan.length} GitHub settings; ${change.description} failed.`,
          affected: [error.message],
          awaiting: remaining,
          nextAction,
          role: "operator",
        }),
      };
    }
  }
  return {
    applied,
    remaining: [],
    report: createStageReport({ stage: "Bootstrap settings", outcome: "succeeded", summary: `Applied ${applied.length} GitHub settings.` }),
  };
}
