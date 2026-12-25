# Runbook

This runbook is for the operator: the person who sets up a group repository, upgrades its tooling and helps when something breaks. The owner team, who run the import, have their own [user guide](user-guide.md). The [README](../README.md) explains what the tool is for and who may use it.

Nothing here is hosted. Setting a group up copies the tooling into the group repository. From then on it runs in that repository's GitHub Actions and on the owner team's own machines.

Terms used here:

- **Group repository:** the repository that holds one group's exported content, vocabulary and graph.
- **Phase:** one of Export, Vocabulary, Graph and Join. Each has its own sub-issue and its own pull request.
- **Division:** a repository that collects the vocabularies of several systems.
- **Extract:** the facts about one system, in `content/_repository/`.
- **`import-gate`:** the required check on every pull request in the group repository.

**Contents:** [Prerequisites](#prerequisites) · [Inputs file](#inputs-file) · [Set up a new group](#set-up-a-new-group) · [Add a source to an existing group](#add-a-source-to-an-existing-group) · [Upgrade the tooling](#upgrade-the-tooling) · [Health checks](#health-checks) · [Bootstrap recovery](#bootstrap-recovery) · [Other problems](#other-problems) · [Roll back](#roll-back)

## Prerequisites

On your machine:

- A clone of this repository. The commands below call its path `HARVESTER`.
- Node.js 24 or later, and Git.
- `gh`, the GitHub CLI, signed in with the `repo`, `workflow` and `read:org` scopes. Check with `gh auth status`. Add missing scopes with `gh auth refresh -s repo,workflow,read:org`.
- Administrator access to the group repository. Set-up changes its settings.
- For the `full` scope only, a clone of the ontology kit. It is read and never changed.

  ```bash
  git clone https://github.com/jamiemitchellconsultants/ontology-kit.git
  ```

Settle these for each group before you start:

- An empty GitHub repository in an organisation. It must have no branch at all, so create it without a README. Set-up protects the default branch. GitHub's Free plan allows that only in a public repository, and `preflight` stops if the plan does not allow it.
- An owner team in the same organisation, written `org/team-slug`. Give it at least two members, because nobody can approve their own pull request.
- The sign-off: a reference to the decision that allows this content to be copied into the group repository, where all its readers can see it.
- What the group exports from. The table under [Set up a new group](#set-up-a-new-group) shows what each choice needs.

Graph and Join need more:

- **Graph** needs a primary division, which is the first repository in `divisions`. That repository must publish the relationship names that graph statements may use, in `relationships/master-list.json`.
- **Join** needs at least one division. You can make one from the public [division-ontology](https://github.com/jamiemitchellconsultants/division-ontology) template.
- Join has not yet passed live acceptance. It is built and tested, but not yet proven against a real division.

## Inputs file

You write one JSON file for each group. Keep it outside both the clone of this repository and the clone of the group repository. It holds references and settings, never a password or a token.

This example is for a Confluence group:

```json
{
  "repo": "acme/billing-knowledge",
  "signOffReference": "https://example.com/decisions/123",
  "ownerTeam": "acme/billing-owners",
  "config": {
    "exportSource": "confluence",
    "group": { "name": "Billing", "slug": "billing" },
    "namespace": "https://example.com/billing/ontology#",
    "modelApprovalReference": "https://example.com/decisions/124",
    "divisions": [],
    "confluence": {
      "site": "https://acme.atlassian.net",
      "cloudId": "<cloud id>",
      "selection": { "spaces": ["BILL"], "rootPageIds": [], "cql": "" },
      "expectedPageCount": 240
    }
  }
}
```

At the top level:

| Key | Meaning |
| --- | --- |
| `repo` | The group repository, `owner/name`. |
| `signOffReference` | The sign-off reference. `preflight` stops without it, whatever the export source. |
| `ownerTeam` | The owner team, `org/team-slug`. It becomes the only code owner. |
| `config` | The group's settings. `install` writes them to `confluence-import.json` in the group repository, with the sign-off and the owner team. The file has this name whatever the group exports from. |

Under `config`, for every group:

| Key | Meaning |
| --- | --- |
| `exportSource` | `confluence`, `repository`, `both`, `division` or `confluence-and-division`. Required. |
| `group.name`, `group.slug` | The group's display name, and a short name for it. The slug is required. |
| `namespace` | The web address that every term of the group starts with, ending in `#` or `/`. It must be the group's own. Vocabulary needs it. Set it now: `install` also copies it to `namespaceUri` in `ontology.config.json`, and the two must always match. |
| `modelApprovalReference` | A reference to the decision that allows an AI model to read this content. The repository export, Vocabulary and Graph need it. |
| `divisions` | The divisions to join, each `owner/name`. The first is the primary division. |
| `localMode` | `true` runs the work without GitHub, for a trial. Leave it out otherwise. |

For Confluence, under `config.confluence`:

| Key | Meaning |
| --- | --- |
| `site` | The site's address, such as `https://acme.atlassian.net`. |
| `cloudId` | The site's cloud id. Open `https://<your site>.atlassian.net/_edge/tenant_info` to find it. |
| `selection` | What to export: `spaces` (space keys), `rootPageIds` (pages, each with everything below it) and `cql` (a Confluence query). Use any of the three. Each page is exported once. |
| `include` | `{"blogPosts": true, "comments": true}` adds blog posts and footer comments. Both are off by default. |
| `expectedPageCount` | How many current pages the selection holds, counted by a Confluence administrator and not by this tool. Do not count blog posts. The Export pull request cannot pass without it. |
| `maxAttachmentBytes` | The largest attachment to copy. The default is 10485760 (10 MiB), and the most is 52428800 (50 MiB). |
| `runner` | The GitHub Actions runner for the export. The default is `ubuntu-latest`. |

For a source repository, under `config`:

| Key | Meaning |
| --- | --- |
| `investigationReference` | A link to the record of the investigation that people made of this repository by hand. The tool checks only that it is set. |
| `repository.url` | The repository's address, with no user name, password or token in it. It cannot change after the first export is approved. |
| `repository.revision` | The branch, tag or commit to read. The default is `HEAD`, the default branch. |
| `repository.paths` | The path rules: which files to read. At least one is needed. |

Each path rule is one of these:

| Rule | Effect |
| --- | --- |
| `{"include": "src/"}` | Reads matching files. `*` and `?` stay inside a folder, `**` crosses folders, and a trailing `/` means everything below. |
| `{"include": "wiki/", "reviewed": true}` | Also says that people have reviewed these documents, so they rank as the best evidence. |
| `{"include": "old/", "encoding": "macintosh"}` | Also names an old text encoding that the tool cannot recognise by itself. |
| `{"exclude": "src/abandoned/", "reason": "Never shipped"}` | Leaves files out. It needs a reason, and wins over every include. |

For division evidence, under `config`:

| Key | Meaning |
| --- | --- |
| `divisionEvidence.repository` | The division repository, `owner/name`. |
| `divisionEvidence.sourceId` | The system's id in that division, `owner/name`. |

## Set up a new group

The steps are the same for every export source. This table shows what differs:

| `exportSource` | Settings to collect | Secrets | The owner team then runs |
| --- | --- | --- | --- |
| `confluence` | `confluence`, `modelApprovalReference` | `CONFLUENCE_TOKEN` | The `import-export` workflow |
| `repository` | `repository`, `investigationReference`, `modelApprovalReference` | None | The `repository-export` skill |
| `both` | All of the above | `CONFLUENCE_TOKEN` | Both, in either order |
| `division` | `divisionEvidence` | None | The `division-export` skill |
| `confluence-and-division` | `confluence`, `divisionEvidence`, `modelApprovalReference` | `CONFLUENCE_TOKEN` | Both, in either order |

Some choices need a decision first:

- **Confluence.** The token belongs to a service account that can read every selected page. It must be a scoped token: the export uses it with the cloud id.
- **Source repository.** Each owner team member who runs the export, or checks its facts, needs their own read access to it. Never create or store a token for it.
- **Division.** The system must be listed in the division, and its owner must have agreed there to publish its usage. Each member who runs the export needs read access to the division repository. If the group repository will be more widely visible than the division, the export may also need the system owner's agreement.
- **Division and source repository together.** One group cannot have both. Set up a separate group for the division evidence.

You can ask your agent to run the `confluence-import` skill, which takes you through all of this. To do it by hand, set these variables first:

```bash
HARVESTER="<path to your clone of this repository>"
INPUTS="<path to the inputs file>"
REPO="<owner>/<group repository>"
CHECKOUT="<path where the group repository's clone will go>"
SCOPE="first-release"
KIT="<path to your ontology-kit clone, for the full scope only>"
```

`SCOPE` is `first-slice` (Export only), `first-release` (Export and Vocabulary) or `full` (all four phases). You can widen it later, but not narrow it.

1. **Add the secret**, for a group that reads Confluence. `gh` asks for the value and does not show it:

   ```bash
   gh secret set CONFLUENCE_TOKEN --repo "$REPO"
   ```

2. **Run preflight.** It checks the inputs, the repository, whether its default branch can be protected, the team and the secret's name. It changes nothing.

   ```bash
   node "$HARVESTER/bootstrap/confluence-import.mjs" preflight --inputs "$INPUTS"
   ```

   If it fails, put right each problem it lists and run it again. A team with fewer than two members is a warning.

3. **Clone the group repository**, outside the clone of this repository:

   ```bash
   gh repo clone "$REPO" "$CHECKOUT"
   ```

4. **Apply the baseline** in that clone. The baseline is a standard set of files, which includes the ontology kit. It comes from the `/init-repo` skill of the public [`pencils-down`](https://github.com/jamiemitchellconsultants/pencils-down) plugin, version 2.3.3 or later.

   - In Claude Code, install the plugin, open the group clone and run `/init-repo`:

     ```
     /plugin marketplace add jamiemitchellconsultants/pencils-down
     /plugin install pencils-down@pencils-down
     ```

   - With another agent, or by hand, run the `pencils-down-init` command from the plugin's [init-repo instructions](https://github.com/jamiemitchellconsultants/pencils-down/blob/main/plugins/pencils-down/skills/init-repo/SKILL.md).

   Either way, choose `--stack none`, and decline its GitHub settings step. This tool applies the settings last.

   Then replace the placeholder terms. The baseline writes `docs/ontology.ttl` with `Example*` rows, which are rows whose names contain that word. Any row left there stays in the group's published vocabulary. Follow step 3, "Replace the placeholder ontology", of the same [init-repo instructions](https://github.com/jamiemitchellconsultants/pencils-down/blob/main/plugins/pencils-down/skills/init-repo/SKILL.md), and run the checks it lists. Keep only a few real terms: they stay in the vocabulary too.

5. **Install the tooling.** It writes the files, commits them and pushes the commit.

   ```bash
   node "$HARVESTER/bootstrap/confluence-import.mjs" install --checkout "$CHECKOUT" --inputs "$INPUTS" --scope "$SCOPE"
   ```

   For the `full` scope, name the ontology kit clone too:

   ```bash
   node "$HARVESTER/bootstrap/confluence-import.mjs" install --checkout "$CHECKOUT" --inputs "$INPUTS" --scope full --kit "$KIT"
   ```

   Its report ends by asking you to commit and push. That is already done, so go on to the next step.

6. **Create the issues:** one tracking issue, with a sub-issue for each phase.

   ```bash
   node "$HARVESTER/bootstrap/confluence-import.mjs" issues --repo "$REPO" --checkout "$CHECKOUT"
   ```

7. **Apply the GitHub settings.** The command lists every change. It makes them only if you type `yes`.

   ```bash
   node "$HARVESTER/bootstrap/confluence-import.mjs" settings --repo "$REPO" --inputs "$INPUTS"
   ```

   The changes are:
   - three labels: `import-phase`, `count-acknowledged` and `gate-override`;
   - no rebase merges;
   - protection for the default branch, which needs the `import-gate` check and one approval from the owner team, and drops an approval when new commits arrive;
   - write access for the owner team. Without it, its approvals do not count.

8. **Check that the group is ready:**

   ```bash
   node "$HARVESTER/bootstrap/confluence-import.mjs" check --repo "$REPO" --inputs "$INPUTS" --checkout "$CHECKOUT"
   ```

   Follow each recovery step it lists, then run it again, until it reports `succeeded`. [Bootstrap recovery](#bootstrap-recovery) explains each one.

9. **Hand over.** Give the owner team the [user guide](user-guide.md).

If the default branch is not `main`, add `--branch <name>` to `preflight`, `settings` and `check`.

## Add a source to an existing group

A group holds at most two sources, so there is only ever one to add. The group's pages, vocabulary, graph and finished phases stay as they are. You cannot remove a source later.

| The group has | You can add | Option | `exportSource` becomes |
| --- | --- | --- | --- |
| `confluence` | A source repository | `--add-repository` | `both` |
| `confluence` | Division evidence | `--add-division` | `confluence-and-division` |
| `division` | A Confluence export | `--add-confluence` | `confluence-and-division` |

Any other combination needs a new group.

1. Save the new settings as a JSON file, outside the group's clone. Use the shape for your option:

   For `--add-repository`:

   ```json
   {
     "investigationReference": "<link>",
     "repository": {
       "url": "https://github.com/<org>/<source>.git",
       "revision": "HEAD",
       "paths": [
         { "include": "src/" },
         { "exclude": "src/abandoned/", "reason": "Never shipped" }
       ]
     }
   }
   ```

   For `--add-division`:

   ```json
   { "repository": "<division owner>/<name>", "sourceId": "<the system's id in the division>" }
   ```

   For `--add-confluence` (`modelApprovalReference` is needed only if the group will run Vocabulary):

   ```json
   {
     "modelApprovalReference": "<reference>",
     "confluence": {
       "site": "https://<site>.atlassian.net",
       "cloudId": "<cloud id>",
       "selection": { "spaces": ["<KEY>"] },
       "expectedPageCount": 240
     }
   }
   ```

2. Update the group's clone to the newest default branch, with no uncommitted changes.

3. Show the plan. This changes nothing:

   ```bash
   ADDITION="<path to the settings file>"
   node "$HARVESTER/bootstrap/confluence-import.mjs" upgrade --checkout "$CHECKOUT" --add-repository "$ADDITION" --dry-run
   ```

   Use `--add-division` or `--add-confluence` in place of `--add-repository` where that is your case.

4. Run the same command without `--dry-run`. It changes `exportSource` and adds the new settings in `confluence-import.json`, installs the files for the new source, and pushes the branch `import/tooling-upgrade`.

5. Open a pull request from that branch, and have the owner team review and merge it. It is an ordinary pull request and closes no phase.

6. Finish the addition:
   - **Source repository:** make sure `modelApprovalReference` is set in `confluence-import.json`. The owner team then runs the `repository-export` skill.
   - **Division evidence:** the owner team then runs the `division-export` skill.
   - **Confluence:** add the `CONFLUENCE_TOKEN` secret as for a new group. Update the group's clone, then run `issues` again. That reopens the Export sub-issue, and the Confluence export then closes it.

     ```bash
     node "$HARVESTER/bootstrap/confluence-import.mjs" issues --repo "$REPO" --checkout "$CHECKOUT"
     ```

## Upgrade the tooling

Upgrade when a new release has something the group needs, or to add phases. An upgrade replaces only the files that the tooling owns, which `import/tooling.json` lists. It leaves the content, vocabulary and graph alone. It deletes a listed file only at a path that the tooling installs to, so a wrong entry in that list costs the group nothing. It changes other files in three cases only:

- It adds `READING.md`, the reader's note, to `ignorePaths` in `ontology.config.json` if it is not there.
- When you [add a source](#add-a-source-to-an-existing-group), it changes `confluence-import.json`.
- When you widen the scope to `full`, it also runs the ontology kit's installer. That adds a section to `AGENTS.md`, and changes `namespaceUri` and `sourceGraph` in `ontology.config.json`. It adds two workflows (`source-graph-check.yml` and `source-graph-render.yml`), about 20 scripts, `docs/source-knowledge-graph.md` and the starter files of the graph. **The dry run does not list these files.** You see them in the pull request.

1. Get the newest release, and update the group's clone to its newest default branch:

   ```bash
   git -C "$HARVESTER" pull
   git -C "$CHECKOUT" switch main
   git -C "$CHECKOUT" pull
   ```

2. Show the plan. Read the first sections before you go on, because they name what the upgrade will replace:

   - **Locally edited tooling files that will be replaced.** Someone in the group edited a tooling file.
   - **Files of the group's own that will be replaced, because the tooling now ships these paths.** The group has a file of its own where the new release puts one, such as a pull request template or `READING.md`. If the group wants to keep it, the owner team moves it to another path by pull request first. Then update the clone and show the plan again.

   The plan can end with **Listed in import/tooling.json but not tooling files**. Those paths are in the list by mistake. The upgrade leaves the files as they are and takes the paths off the list.

   ```bash
   node "$HARVESTER/bootstrap/confluence-import.mjs" upgrade --checkout "$CHECKOUT" --dry-run
   ```

3. Run it:

   ```bash
   node "$HARVESTER/bootstrap/confluence-import.mjs" upgrade --checkout "$CHECKOUT"
   ```

   To add phases, name the wider scope. The `full` scope needs the ontology kit clone:

   ```bash
   node "$HARVESTER/bootstrap/confluence-import.mjs" upgrade --checkout "$CHECKOUT" --scope full --kit "$KIT"
   ```

   The command pushes the branch `import/tooling-upgrade`. If an earlier upgrade left that branch on GitHub and its pull request is merged, the push replaces it. If the command stops with `The upgrade was not pushed`, it has put the clone back as it was: put right what the message names, then run the command again.

4. Open a pull request from `import/tooling-upgrade`, and have the owner team review and merge it.

5. Update the group's clone again, then bring the sub-issues up to date:

   ```bash
   node "$HARVESTER/bootstrap/confluence-import.mjs" issues --repo "$REPO" --checkout "$CHECKOUT"
   ```

After an upgrade with newer rules for spotting secrets, the owner team's next repository export checks every selected file and every published text again.

## Health checks

Run the `scripts/` commands in a clone of the group repository.

| Question | Where to look | Healthy |
| --- | --- | --- |
| Is the group set up completely? | `node "$HARVESTER/bootstrap/confluence-import.mjs" check --repo "$REPO" --inputs "$INPUTS" --checkout "$CHECKOUT"` | `succeeded`, with the phases you expect |
| Did the Confluence export work? | The `import-export` workflow run and its summary | `Export: succeeded`, then `Export publish: succeeded` |
| Can the repository export start? | `node scripts/repository-export.mjs preflight` | `succeeded` |
| How old are the facts from a source repository? | `node scripts/repository-export.mjs status` | "The extract is up to date" |
| Is a repository export unfinished? | `node scripts/repository-export.mjs resume`, in the clone of the member who started it | `No open run`. Otherwise it lists the facts, gaps and topics that still need work |
| Has a source change sent terms or claims back? | `node scripts/import-vocabulary.mjs returned` and `node scripts/import-graph.mjs returned`. Both exist only after a repository export | Empty lists |
| Can the division export start? | `node scripts/division-export.mjs preflight` | `succeeded` |
| Can a pull request merge? | Its `import-gate` check and summary | Passed |
| What is left in Vocabulary or Graph? | `node scripts/import-vocabulary.mjs resume` or `node scripts/import-graph.mjs resume` | Lists the open questions and proposals |
| Has each division taken the vocabulary? | `node scripts/import-join.mjs status` | Each division shows `current` |
| Where did something come from? | `node scripts/import-handoff.mjs --path <file>`, `--term <name>`, `--claim <id>` or `--fact <id>` | Its source, pull request and approval |

Work that is not published exists only in one member's clone, in `import/repository-progress.json`, `import/vocabulary-progress.json` or `import/graph-progress.json`. If that clone is lost, so is the work. Another member cannot see it or carry it on.

Most commands end with a report in the same form: the stage and its outcome, what happened, what is affected, the next action and who takes it.

## Bootstrap recovery

`check` reads the group's settings on GitHub and the files in your clone. It changes nothing. Update your clone first, or it reports files as they were. Each missing item comes with a recovery step.

| `check` reports | What it means | What to do |
| --- | --- | --- |
| `label …` | A label is missing | Run `settings` again. |
| `rebase merges disallowed` | The repository allows rebase merges | Run `settings` again. |
| `branch protection with import-gate and code-owner review on …` | The default branch is not protected, or a rule is missing | Run `settings` again. |
| The same, with `(cannot be read: …)` | GitHub refuses to show the protection, for the reason given. The usual one is a private repository on the Free plan. | Put the reason right: for the Free plan, make the repository public or move its owner to a paid plan. Then run `settings` again. |
| `stale approvals dismissed on …` | An approval would survive new commits | Run `settings` again. |
| `owner team … with write access` | The team cannot write, so its approvals do not count | Run `settings` again. |
| `secret …` | An Actions secret is missing. Only its name is checked, never its value. | Add it under Settings → Secrets and variables → Actions. |
| `tracking issue`, or `sub-issue for …` | An issue is missing | Run `issues` again. It creates only what is missing. |
| `import/tooling.json` | The list of installed files is missing or cannot be read | [Restore it by pull request](#restore-a-file-by-pull-request). `upgrade` cannot run without it. |
| `tooling file …` | An installed file is missing | Follow [Restore a tooling file](#restore-a-tooling-file). |
| `a valid confluence-import.json` | The settings file is missing or has a mistake | Correct it by pull request, or [restore it](#restore-a-file-by-pull-request). |
| `CODEOWNERS naming only the owner team` | `.github/CODEOWNERS` is missing or has other lines | By pull request, make its only line `* @<org>/<team>`. If `confluence-import.json` is also listed, correct that first. |
| `content/** in ontology.config.json ignorePaths` | The vocabulary check would read exported content | By pull request, add `"content/**"` to `ignorePaths` in `ontology.config.json`. |

### Settings that were not applied

`settings` reports `incomplete` in two cases:

- **"GitHub settings were not changed."** You did not type `yes`. Run it again.
- **"Applied … of … GitHub settings; … failed."** It stopped at the first change that failed, and lists that one and those still to make.

In the second case, read the error under "Affected". The usual causes are that you are not an administrator of the repository, that the owner team does not exist or you cannot see it, or that the plan does not allow branch protection on a private repository. Put that right, then run `settings` again. Changes that are already made do no harm.

You can also make the remaining changes by hand in the repository's Settings. Then run `check`.

### Installation that did not finish

`install` runs once. If it stops before it writes `import/tooling.json`, put the problem right and run it again. If the file is there, a second run says that the clone "is already bootstrapped". Look at what is left:

```bash
git -C "$CHECKOUT" status
git -C "$CHECKOUT" log --oneline -3
```

- **The commit is there but was not pushed.** Check your access to the repository, then run `git -C "$CHECKOUT" push origin HEAD`. Files under `.github/workflows/` need the `workflow` scope in `gh`.
- **The files are there but were not committed**, for example because Git did not know your name. Set `user.name` and `user.email`, then:

  ```bash
  git -C "$CHECKOUT" add -A
  git -C "$CHECKOUT" commit -m "chore(import): install the import tooling"
  git -C "$CHECKOUT" push origin HEAD
  ```

`install` can also stop with one of these. Nothing has been committed.

| Message | What to do |
| --- | --- |
| `exportSource is missing: …` | Add `exportSource` to the inputs file's `config`. |
| `repository.url holds a credential; remove it` | Take the user name, password or token out of the address. If it was shared anywhere, have its owner replace it. |
| `--kit is required for the full scope` | Add `--kit` with the path of your ontology kit clone. |
| `The ontology kit is not installed in …` | Apply the `/init-repo` baseline first. |
| Any other message that names a setting | Correct that setting in the inputs file. |

### Restore a tooling file

First see whether the file is missing only in your clone:

```bash
git -C "$CHECKOUT" status
```

If it is listed as deleted there, bring it back with `git -C "$CHECKOUT" restore <file>`. Nothing else is needed.

If the deletion was committed, `upgrade` puts the file back. The recovery step that `check` prints is this command:

```bash
node "$HARVESTER/bootstrap/confluence-import.mjs" upgrade --checkout "$CHECKOUT"
```

Open a pull request from `import/tooling-upgrade`. If your clone of this repository is newer than the group's tooling, this upgrades the rest too. If `import-gate` cannot run on the pull request, see [Merge a repair that the gate cannot check](#merge-a-repair-that-the-gate-cannot-check).

### Restore a file by pull request

The default branch is protected, so a restored file goes through a pull request. Run this in the group's clone:

```bash
FILE="import/tooling.json"
git switch main
git pull
git log --oneline --diff-filter=AM -- "$FILE"
```

The list shows each commit that added or changed the file, newest first. Choose the newest one in which the file was still right, and put that version back:

```bash
COMMIT="<the commit you chose>"
git switch -c restore-file
git checkout "$COMMIT" -- "$FILE"
git commit -m "fix: restore $FILE"
git push -u origin restore-file
gh pr create --fill
```

A member of the owner team approves it. After it merges, update your clone and run `check` again.

### Merge a repair that the gate cannot check

`import-gate` runs the files on the default branch, not those in the pull request. So a repair cannot help its own check. The check fails, however often you run it, when the default branch has one of these faults:

- `import/tooling.json` is there but cannot be read. The log of the check says "Import gate: could not run". If the file is missing altogether, the gate passes.
- A file that the gate itself needs is missing: one in `scripts/import/gate/` or `scripts/import/lib/`, or `.nvmrc`.

A repository administrator must then merge the repair past the failed check. The protection that `settings` applies allows this. Before that, check the pull request:

1. The check failed because of the file that this pull request repairs, and for no other reason. Read its log.
2. The pull request changes only the files you meant to restore or upgrade:

   ```bash
   gh pr diff <number> --name-only
   ```

3. On the pull request's branch, `check` no longer lists the file.
4. A member of the owner team has approved it.

Then the administrator merges it:

```bash
gh pr merge <number> --admin --merge
```

Update your clone and run `check` again. The next pull request is checked as usual.

## Other problems

### Preflight, issues and upgrade

| What you see | What to do |
| --- | --- |
| `signOffReference is missing` | Add the sign-off reference at the top level of the inputs file. |
| `The repository … is not empty` | Set-up needs a repository with no branches. Use a new one. If this group is already set up, run `upgrade` instead. |
| `Missing Actions secrets: …` | Add each one, as step 1 of [Set up a new group](#set-up-a-new-group) shows. |
| The command stops with `HTTP 404` | Check the repository name, the team name and your `gh` sign-in. |
| `the file that … names cannot be read as JSON` | Check the path and the content of the settings file. |
| `… cannot be added: …` | The message says why. A group that has a repository export cannot take division evidence, or the reverse: set up a new group. |
| `confluence-import.json has changes that are not committed`, when you add a source | Commit or undo them in the group's clone, then run `upgrade` again. |
| `an upgrade cannot narrow the delivery scope` | Leave out `--scope`, or name the present scope or a wider one. |
| `Files of the group's own that will be replaced …` in the plan | The group has its own file at a path that the new release ships. To keep it, have the owner team move it by pull request before you run `upgrade`. After an upgrade that replaced it, the old content is still on the default branch until the upgrade's pull request merges. |
| `Listed in import/tooling.json but not tooling files …` in the plan | The list names paths that the tooling does not own. Nothing to do: the upgrade leaves those files alone and corrects the list. If the tooling files are otherwise up to date, the upgrade's pull request changes only `import/tooling.json`. |
| `The upgrade was not pushed: …` | The commit or the push failed, and the message gives git's reason. The group's clone is back as it was, on the branch it started on. Put the reason right, then run `upgrade` again. |
| `origin already has import/tooling-upgrade, and it holds changes that this checkout does not` | An earlier upgrade's branch is on GitHub, and its changes are not in the clone. Nothing was written. Merge or close that branch's pull request. Update the clone to the newest default branch, then run `upgrade` again. If the message comes back, delete the branch with `git -C "$CHECKOUT" push origin --delete import/tooling-upgrade`, then run `upgrade` again. |
| `… not committed, so an earlier upgrade stopped before its commit` | An upgrade was interrupted, and its files are in the clone. Set them aside with `git -C "$CHECKOUT" stash --include-untracked`. Switch to the newest default branch, then run `upgrade` again. |
| `The checkout is on import/tooling-upgrade, and origin does not have its latest commit` | An earlier upgrade was committed and not pushed. Switch to the newest default branch, then run `upgrade` again. |

### The Confluence export

| What you see | What to do |
| --- | --- |
| `The export cannot start: … empty in confluence-import.json` | Set `signOffReference` and `frozenAt` by pull request. Then run the workflow again. |
| `The export cannot start: the Actions secret …` | Add the secret. |
| `The selection could not be fully resolved` | A space, page or query could not be read. Check its key or id, and the service account's access. |
| `… changed during the export` | Someone edited a page. Ask the Confluence administrators to stop edits, then run the workflow again. |
| `… could not be read again, so the freeze was not verified` | A page was deleted or restricted during the run, or Confluence kept failing. Check that the pages named still exist and that the service account can read them. Then run the workflow again. |
| `The export stopped before it finished …` | An error that the export did not expect. Run the workflow again. If it stops the same way, report it with the run's log. |
| `The open pull requests could not be read from GitHub, so nothing was published` | The workflow's token cannot read pull requests, or GitHub did not answer. Check the workflow's permissions, then run it again. |
| `The default branch … could not be fetched from origin, so nothing was published` | The workflow cannot read the repository. Check its access, then run it again. |
| `The push to import/export was rejected, so nothing was published` | No Export pull request is open, and GitHub refused the push. A repository administrator checks the workflow's permission to write contents, and any branch protection or repository rule that covers `import/export`. Then run the workflow again. |
| `The push to import/export was rejected: the branch moved during the run` | The Export pull request got a new revision while the run was going. Run the workflow again with `replace-revision` set to the pull request's current head, if a replacement is still wanted. |
| `The export is the same as …, so there was nothing to publish` | The run exported what is already there. Nothing is needed, unless a different export was expected. In that case check the selection and run the workflow again. |
| `Publishing stopped on an error it did not expect` | Look at `import/export`: a published export's commit names its run. Report the error with the run's log. |
| The workflow reached its time limit of six hours | Nothing was published. Run it again. If it happens again, choose a smaller selection for the group. |
| `Export pull request … is open` | To replace the export under review, see [Replace an export under review](user-guide.md#replace-an-export-under-review). |

A failed run publishes nothing. The `import/export` branch keeps the last good result.

### The repository export

| What you see | What to do |
| --- | --- |
| Settings listed as affected | Set each one in `confluence-import.json` by pull request. |
| `Your own Git access cannot read …` | Check the member's Git sign-in. Then ask the repository's owners for read access. Never use a shared token. |
| `… matches no path`, or `… is not a branch, tag or commit` | Correct that path rule or revision. `node scripts/repository-export.mjs survey` shows what is there. |
| `… Restore the original settings to finish the run …` | The path rules or revision changed during a run. Put them back and finish, or run `abandon` if the team agrees to lose the unfinished work. |
| `The pinned commit is unavailable` | The source repository's history was rewritten during a run. Restore the commit there, or run `abandon` and start again. |
| `The run is not finished` | Finish each item it lists, then publish again. |
| A path is `failed` | The source repository has its own ontology, and it cannot be read. Ask the repository's owners to correct it. Then run `abandon` and start again at the corrected commit. |
| `Another export was approved after this run began` | Run `abandon`, update the clone and start again. |
| `A secret is suspected …` | Reword or drop the text it names. Never repeat the value. |

### The division export

| What you see | What to do |
| --- | --- |
| Settings listed as affected | Set `divisionEvidence.repository` and `divisionEvidence.sourceId` by pull request. |
| `Could not read the division repository …` | Check the member's Git and `gh` sign-in, and their read access to the division. |
| `… has no commit, branch or tag named …` | Check the name given to `--commit`. |
| `dist/usage.json is not in the division repository …` | The division has not published usage yet. Ask its stewards, the people who look after it. |
| `dist/usage.json: …` with a place in the file | The division's file is not valid, or is in a newer format. Ask its stewards to rebuild it. If it is newer, upgrade the group's tooling. |
| `… does not list the source …`, or `The source has not agreed to publish its usage` | Ask the system's owners to register it and agree to publish, in the division. |
| `The division lists the source's graph as unavailable` (or `invalid`) | Ask the division's stewards to put it right. What is already published stays. |
| `… would reach readers the source did not agree to` | Make the group repository no more visible than the division, or get the system owner's agreement and export with `--readers-approved <reference>`. |
| `The source id … names the source repository …` | That is another system. Set up a new group for it. |
| `… has commits the export did not make` | Merge or close that work, or run `export --replace <head commit>`. That starts again from the default branch and drops every decision in the open pull request, so write those down first. |

### Publishing the graph

| What you see | What to do |
| --- | --- |
| `The kit's check failed, so nothing was committed: …` | The ontology kit refused the graph, and no pull request was opened. The lines under "Affected" say why. The owner team corrects the claims with the `import-graph` skill, then publishes again. Do not edit the graph's files by hand. |
| `The view of the graph could not be rendered …` or `The rendered view of the graph failed the kit's check …` | The claims passed the kit's check, and the view did not follow. When the report says that nothing was committed, correct the graph and publish again. When it says that the accepted claims are committed on `import/graph`, publish again from that branch. |
| `Nothing changed since the last round, so nothing was committed …` | A vocabulary publish found the terms as they were published. Nothing is needed. To change the vocabulary, steer the terms with the `import-vocabulary` skill first. |

### The `import-gate` check

Its summary on the pull request names each problem.

| What it says | What to do |
| --- | --- |
| `Failed item …` | A page or attachment could not be exported. Correct it in Confluence if needed, then replace the export. |
| `Attachment … is recorded as copied to …, but the export does not hold that file` | The manifest lists a copied attachment that the commit does not hold. Do not add the file by hand. Replace the export. |
| `expectedPageCount is not set` | Set it in `confluence-import.json` with a pull request of its own, and merge that first. The check reads the count from the default branch, not from the Export pull request. |
| `Exported pages: …; expected …` | Correct `expectedPageCount` with a pull request of its own, and merge that first. Or accept the difference: add the `count-acknowledged` label, and explain it under "Count difference" in the pull request, naming the export revision. |
| `This pull request changes confluence.expectedPageCount …` | Take that change out of the Export pull request. Set the count with a pull request of its own, and merge that first. |
| `Manifest: totals.… is …, but the items give …` | The totals in `content/manifest.json` do not match its list of items. Do not edit the file by hand. Replace the export. |
| `… needs the … phase to be complete first` | Merge the earlier phase first. The `gate-override` label lets a phase through early. Use it rarely, and say why in the pull request. |
| `The … phase is deferred` | The group does not have this phase. Widen the scope with an upgrade. No label helps. |
| `This pull request closes more than one phase sub-issue …` | Keep the "Closes" line for the phase that the pull request delivers, and delete the others from its text. Open a separate pull request for each other phase. No label helps. |
| `The selection is fixed after export` | Put `confluence.selection` and `confluence.include` back. A different selection needs a new group. The check looks only at what the pull request itself changes, so a branch that is behind the default branch does not fail for it. |
| `… only an Export pull request may change content/_repository/` | Undo the change. Only the export's own commands may write there. |
| `… only a repository Export pull request may change the path rules or the revision` | Put them back. The owner team changes them as part of a new export. This also applies to a branch that was made before the first export merged. |
| `… the source repository's address cannot change once its export is approved` | Put the address back. Another system's evidence goes in a new group. |
| `… divisionEvidence changes only in a division Export pull request` | Put it back, and make the change with the division export. |
| `… would close the Export sub-issue …` | The group's other source is not exported yet, or must be the one to close it. Delete the "Closes" line from the pull request's text. The link that a Confluence export run prepares already leaves the line out while the repository source has no approved export. |
| `… cites division evidence` | A term or graph statement rests on division facts, in its record or in a file of the graph. Remove that citation. |
| `… was changed in import/graph-progress.json, but an Export pull request decides no claim` | An Export pull request changed, added or removed an accepted graph statement. Undo that change. The owner team decides statements with the `import-graph` skill. |
| `Claim … in … uses …, which is not on the primary division's RelationshipMasterList` | A file of the graph other than the import's own holds a statement, and the check reads every Turtle file under the graph's folder. Remove the statement, or use a relationship on the division's list. |
| `… holds a statement right after a prefix line` | In the vocabulary's Turtle file, put an empty line between the prefix lines and the first statement. Otherwise the ontology kit does not read that statement. |
| `… is declared by the group, but the source's own ontology defines it` | The owner team runs Vocabulary and reuses the source's term, renames its own or drops it. |
| `import-gate: pull request … has moved` | A newer commit has its own check. Nothing to do. |

Other checks in the group repository come from the baseline or the ontology kit. Set-up does not make them required:

- `feature-gate` fails a pull request with no correct `AI-Fingerprint` line. The exports write that line for you.
- `source-graph-markdown` fails in a `full` group until the first graph is published.
- `source-graph` can fail on the default branch if a Graph pull request merged while an export was open. The next export that changes something puts it right. To avoid it, merge an open Export pull request before a Graph one.

## Roll back

- **A tooling upgrade.** Revert its pull request. Or check out the earlier release in your clone of this repository, run `upgrade` and open a pull request. An earlier release may not know a setting or an export source that a later one added.

  ```bash
  git -C "$HARVESTER" checkout <earlier release tag>
  node "$HARVESTER/bootstrap/confluence-import.mjs" upgrade --checkout "$CHECKOUT" --dry-run
  ```

  Afterwards, put your clone back on the newest release, or later upgrades will use the old one:

  ```bash
  git -C "$HARVESTER" switch main
  ```

- **A source that you added.** Before its first export merges, revert the upgrade's pull request. After that, it cannot be removed.
- **A Confluence export that you added to a `division` group.** Before its first export merges, you can undo it, but the Export sub-issue must be open. While it is closed, `import-gate` fails the revert with "The selection is fixed after export".
  1. If you have not run `issues` since the upgrade merged, update the group's clone and run it now. It reopens the Export sub-issue.
  2. Revert the upgrade's pull request, and merge the revert. If its check had already failed, run the check again.
  3. If the division's own export has been approved, close the Export sub-issue again, as completed:

     ```bash
     gh issue close <number of the Export sub-issue> --repo "$REPO" --reason completed
     ```
- **A Confluence Export, Vocabulary, Graph or Join pull request merged by mistake.** Revert it with a pull request, approved like any other. If a later phase has merged too, revert that one first. Then reopen the phase's sub-issue if it is closed. Do not use the group for a different selection of pages: set up a new group.
- **A repository or division Export pull request merged by mistake.** Do not revert it. Correct the facts, or export again. Both keep a record of what changed. `import-gate` fails a plain revert, so an administrator would have to force the merge.
- **The wrong division commit.** Export again with `--commit <the right commit>`. Going back is allowed, and the pull request says so.
