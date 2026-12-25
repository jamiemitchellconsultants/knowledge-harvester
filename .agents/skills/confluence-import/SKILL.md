---
name: confluence-import
description: Use when an operator prepares an empty group repository for an import, checks whether a bootstrapped group repository is complete, or upgrades its tooling. Runs the confluence-import bootstrap from this repository.
---

# Bootstrap a group repository

You are helping the operator prepare one group repository for a one-shot import. The bootstrap and the tooling it installs come from the tool root. Never print or read a secret's value.

**Find the tool root first.** It is the nearest folder above this skill's own folder that contains `bootstrap/confluence-import.mjs`. Put its absolute path in place of `<tool-root>` in every command below, and keep the quotes. The commands work from any folder. If there is no such folder, stop and tell the operator that the installation is incomplete. Write the inputs file and any settings file outside the tool root.

1. **Write the inputs file.** Ask which `ExportSource` the group uses first. Record `confluence`, `repository` or `both` in `config.exportSource`. For a system whose evidence comes from a division ontology, record `division`, or `confluence-and-division` when the group also exports Confluence pages, and collect `divisionEvidence.repository` (the division repository, `owner/name`) and `divisionEvidence.sourceId` (the system's source id in the division) under `config`. A group never combines division evidence with a repository export. Ask for the group repository (`owner/name`), the data-transfer sign-off reference, the owner team (`org/team-slug`) and the group name and slug. Save the JSON with top-level `repo`, `signOffReference`, `ownerTeam` and `config`. Put the name and slug in `config.group`. Ask which phases the group will run, now or later, and ask only for the settings that those phases and each chosen source need. Bootstrap does not report a missing `namespace`, `modelApprovalReference` or `divisions`: the owner team's phase stops instead. All three go under `config`:
   - `namespace`, for a group that will run Vocabulary: the web address that every term of the group starts with, ending in `#` or `/`. It must be the group's own. Install copies it to `namespaceUri` in `ontology.config.json`, and the two must always match.
   - `modelApprovalReference`, for a group that will run a repository export, Vocabulary or Graph: a reference to the decision that allows an AI model to read this content.
   - `divisions`, for a group that will run Graph or Join: a list of the division repositories to join, each `owner/name`. The first is the primary division, whose relationship names Graph uses.

   Then the settings of each chosen source:
   - For Confluence, collect `confluence.site`, `confluence.cloudId`, the selection and `expectedPageCount` under `config`.
   - For a repository, collect `investigationReference`, the address without credentials (`repository.url`), the revision (`repository.revision`, default `HEAD`) and the path rules (`repository.paths`) under `config`. Ask for a reason for each exclusion.
2. **Preflight.** For a group with a Confluence export (`confluence`, `both` or `confluence-and-division`), first have the operator add the token in their own terminal with `gh secret set CONFLUENCE_TOKEN --repo <owner/name>`, which asks for the value. Never ask for a value, run that command for them or take a value in the chat. `CONFLUENCE_TOKEN` is the only secret unless `confluence.auth` is `basic`, which only the synthetic test site may use and which also needs `CONFLUENCE_EMAIL`, added the same way. A `repository` or `division` group needs no secret. Then run `node "<tool-root>/bootstrap/confluence-import.mjs" preflight --inputs "<file>"`. Stop if it fails, and show the operator each problem; nothing has been changed.
3. **Apply the baseline.** First clone the group repository outside the tool root: `<dir>` in every later command is that clone's path. Apply the `/init-repo` baseline there with `--stack none`. It is the `/init-repo` skill of the `pencils-down` plugin, version 2.3.3 or later. An agent without plugins runs the `pencils-down-init` command in that plugin's `init-repo` instructions at `https://github.com/jamiemitchellconsultants/pencils-down`. Decline its GitHub settings step: bootstrap applies the settings last. Whether the skill or the command ran, also do step 3 of those instructions: replace the `Example*` rows in `docs/ontology.ttl` with a few real terms, rebuild and run its checks. Any row left there stays in the group's published vocabulary.
4. **Install the tooling** with `node "<tool-root>/bootstrap/confluence-import.mjs" install --checkout "<dir>" --inputs "<file>" --scope <first-slice|first-release|full>`. The `full` scope also needs the ontology kit: clone `https://github.com/jamiemitchellconsultants/ontology-kit` outside the tool root and add `--kit "<path>"`, naming that clone. Install runs the kit's installer with the source graph option first. An upgrade that widens the scope to `full` needs the clone too: `node "<tool-root>/bootstrap/confluence-import.mjs" upgrade --checkout "<dir>" --scope full --kit "<path>"`. A `division` group needs no `full` scope to start: `first-slice` gives the Export sub-issue only. Use a wider scope when the operator wants Vocabulary, Graph or Join too; an upgrade that widens it later, followed by the next step's command, adds those sub-issues.
5. **Create the tracking issues** with `node "<tool-root>/bootstrap/confluence-import.mjs" issues --repo <owner/name> --checkout "<dir>"`.
6. **Apply the GitHub settings** with `node "<tool-root>/bootstrap/confluence-import.mjs" settings --repo <owner/name> --inputs "<file>"`. They include write access for the owner team, without which its approvals do not count as code-owner reviews. It shows every change first and applies them only if the operator types yes.
7. **Check readiness** with `node "<tool-root>/bootstrap/confluence-import.mjs" check --repo <owner/name> --inputs "<file>" --checkout "<dir>"`, and follow every recovery step it lists until it reports succeeded.

## Add a source repository to an existing group

Use this when a group that was bootstrapped for Confluence only also wants facts from a source repository. Its pages, vocabulary, graph and completed phases stay as they are. No upgrade removes a source.

1. **Collect the settings.** Ask the operator for the investigation reference, the repository's address without credentials, the revision (default `HEAD`) and the path rules, with a reason for each exclusion. Save them as JSON outside the group checkout: `{"investigationReference": "...", "repository": {"url": "...", "revision": "HEAD", "paths": [{"include": "..."}, {"exclude": "...", "reason": "..."}]}}`.
2. **Show the plan** with `node "<tool-root>/bootstrap/confluence-import.mjs" upgrade --checkout "<dir>" --add-repository "<file>" --dry-run`. The checkout must be on an up-to-date default branch. Show the operator each problem it names, and every file that the plan says it will replace: a locally edited tooling file, or a file of the group's own at a path the tooling now ships.
3. **Run it** without `--dry-run` once the operator agrees. It sets `exportSource` to `both`, adds the settings, installs the export's files and pushes `import/tooling-upgrade`. It changes no other setting, except that it adds `READING.md` to `ignorePaths` in `ontology.config.json` when the group does not list it yet.
4. **Open a pull request** from `import/tooling-upgrade` into the default branch. It is an ordinary pull request and closes no phase sub-issue.
5. After it merges, the owner team runs the `repository-export` skill in the group repository. If the group has a published graph, the export keeps the graph's records in step by itself.

## Add division evidence to an existing Confluence group

Use this when a Confluence group also wants facts from a division ontology's usage projection. Its pages, vocabulary, graph and completed phases stay as they are.

1. **Collect the settings** as JSON outside the group checkout: `{"repository": "<division owner/name>", "sourceId": "<the system's source id>"}`.
2. **Show the plan** with `node "<tool-root>/bootstrap/confluence-import.mjs" upgrade --checkout "<dir>" --add-division "<file>" --dry-run`, and show the operator each problem it names. A group with a repository export is refused: its division evidence goes in a new group of its own.
3. **Run it** without `--dry-run` once the operator agrees. It sets `exportSource` to `confluence-and-division`, adds `divisionEvidence`, installs the division export's files and pushes `import/tooling-upgrade`.
4. **Open a pull request** from `import/tooling-upgrade` into the default branch. After it merges, the owner team runs the `division-export` skill.

## Add a Confluence export to a division group

Use this when a `division` group also wants its Confluence pages. Its division extract, pin and review record stay as they are.

1. **Collect the settings** as JSON outside the group checkout: `{"confluence": {...}}` with the site, cloud id, selection and expected page count, as step 1 collects them for a new group, and `modelApprovalReference` if the group will run Vocabulary.
2. **Show the plan** with `node "<tool-root>/bootstrap/confluence-import.mjs" upgrade --checkout "<dir>" --add-confluence "<file>" --dry-run`, then run it without `--dry-run` once the operator agrees. It sets `exportSource` to `confluence-and-division` and installs the Confluence export.
3. **Open a pull request** from `import/tooling-upgrade`. After it merges, have the operator add the Confluence secrets, as step 2 of the set-up above says, and run `node "<tool-root>/bootstrap/confluence-import.mjs" issues --repo <owner/name> --checkout "<dir>"`, which reopens the Export sub-issue. The Confluence export then closes it.

## What an upgrade's plan replaces

Before any upgrade runs without `--dry-run`, show the operator the plan's first sections. **`Files of the group's own that will be replaced, because the tooling now ships these paths:`** names files that the tooling never installed. If the group wants to keep one, stop: the owner team moves it to another path by pull request first. **`Listed in import/tooling.json but not tooling files`** needs no action. The upgrade leaves those files as they are and takes the paths off the list.

## When an upgrade stops

An upgrade is pushed or it changes nothing. Never tell the operator that the tooling is upgraded unless the command reported `succeeded`.

- **`The upgrade was not pushed: …`:** the commit or the push failed, and the command put the checkout back as it was. Show the operator git's reason, have them put it right, then run the same command again.
- **`origin already has import/tooling-upgrade, and it holds changes that this checkout does not`:** nothing was written. Ask the operator to merge or close that branch's pull request. Update the checkout to the newest default branch, then run the command again. If the message comes back, ask the operator before you delete the branch with `git -C "<dir>" push origin --delete import/tooling-upgrade`, then run the command again. A branch whose changes the checkout already holds, which a merged upgrade leaves behind, needs nothing: the push replaces it and the report says so.
- **`… not committed, so an earlier upgrade stopped before its commit`**, or **`origin does not have its latest commit`:** an earlier upgrade was interrupted. Follow the message: set the changes aside if it says to, switch to the newest default branch, then run the command again.
