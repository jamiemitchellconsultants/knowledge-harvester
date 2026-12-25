# User guide

This guide is mainly for the owner team: the people who run the import in a group repository and decide what is accepted. There are shorter sections for [domain experts](#for-domain-experts), [readers](#read-and-cite-the-results), [division stewards](#for-division-stewards) and [source repository owners](#for-source-repository-owners). Setting the group repository up is the operator's work, in the [runbook](runbook.md).

**Contents:** [Before you start](#before-you-start) · [Export from Confluence](#export-from-confluence) · [Export from a repository](#export-from-a-repository) · [Export from a division](#export-from-a-division) · [Vocabulary](#vocabulary) · [Graph](#graph) · [Join](#join) · [Keep it current](#keep-it-current) · [Work without GitHub](#work-without-github) · [Read and cite the results](#read-and-cite-the-results) · [For domain experts](#for-domain-experts) · [For division stewards](#for-division-stewards) · [For source repository owners](#for-source-repository-owners) · [When something stops](#when-something-stops)

## Before you start

You need:

- a clone of the group repository, on macOS or Windows;
- Node.js 24 or later, Git, and the GitHub CLI, `gh`, signed in;
- an AI coding agent that reads skills, such as GitHub Copilot in agent mode or Claude Code. A skill is a set of instructions that the agent follows.

You do not need the tool's own repository. Everything is in the group repository: the commands in `scripts/`, the skills, the checks, and `READING.md`, a short note for readers.

The work has up to four **phases**: Export, Vocabulary, Graph and Join. Each has a sub-issue and ends with its own pull request. A required check, `import-gate`, enforces the order and each phase's rules. It fails a pull request that closes the sub-issues of two phases, so give each phase its own pull request with one "Closes" line. `import/tooling.json` lists the phases your group has. The others are "deferred", and only an upgrade by the operator adds them.

Three habits help:

- **Read the last report.** Most commands end by saying what happened, what is affected, what to do next and who does it.
- **Start each phase from the newest default branch.** Publishing can leave your clone on a working branch. After a pull request merges, run:

  ```bash
  git switch main
  git pull
  ```

- **Have two people.** Someone in the owner team who did not open a pull request must approve it.

The settings are in `confluence-import.json`, whatever you export from. Change them by pull request. Some must be set before a phase starts:

| Setting | What it holds | Needed by |
| --- | --- | --- |
| `signOffReference` | The approval to copy this content to the group repository's readers | The Confluence and repository exports |
| `frozenAt` | When the Confluence pages were closed for edits, such as `2026-01-31T18:00:00Z` | The Confluence export |
| `modelApprovalReference` | The decision that allows an AI model to read this content | The repository export, Vocabulary and Graph |
| `investigationReference` | The record of your own investigation of the source repository | The repository export |
| `namespace` | The web address that all your terms start with | Vocabulary |

Never put a password or a token in this file.

If you ask an expert for advice before you approve a phase, record it as a comment on that phase's sub-issue. Start it with the heading `### Expert consultation`, and say who you asked and what they said.

## Export from Confluence

For groups whose `exportSource` is `confluence`, `both` or `confluence-and-division`.

### Run it

1. Ask your Confluence administrators to stop edits to the selected pages, and to count the current pages in the selection.
2. By pull request, set `frozenAt` to the time that edits stopped, and check that `confluence.expectedPageCount` is their count. Merge it.
3. Start the export:

   ```bash
   gh workflow run import-export.yml
   ```

   It runs in GitHub Actions. You can also start `import-export` from the repository's Actions tab.

4. Open the run and read its summary. When it succeeds, the result is on the branch `import/export`. When it fails, nothing is published and the summary says why.

### What it writes

- Each page becomes `content/<SPACE>/<page id>-<title>.md`. The top of the file records the page's address, version and dates.
- Attachments up to the size limit are copied beside the page. Larger ones stay as links to Confluence. A copied file keeps its name, except for characters that a Windows checkout cannot hold, which become `_`. Where two attachments of a page would get the same name, the later one gets `-2` before its extension. The manifest records each file's path.
- Links between exported pages point to the copies. Other links keep their address.
- Content that cannot be converted leaves a visible mark, `[unconverted: …]`.
- Text is written so that it shows on GitHub as it was typed in Confluence. A character that Markdown would act on, such as `*`, `<`, `[` or a `#` that starts a line, has a backslash before it in the file.
- `content/manifest.json` lists every selected item with one outcome: `exported`, `failed`, `excluded` (such as drafts and archived pages) or `unsupported` (such as whiteboards). Anything not exported has a reason.

### Review it

1. Open the pull request with the link in the run's summary. The link fills in the text for you.
2. Read the summary of the `import-gate` check. It shows the totals, the marks for unconverted content and the skipped attachments.
3. Compare some pages with Confluence. Record what you checked under "Sampling record".
4. Approve and merge. Your approval covers the list of pages and your sample. It does not say that the pages are right or up to date.

The check fails if any item `failed`, or if the number of pages differs from `expectedPageCount`. If the difference is right, add the `count-acknowledged` label, and explain it under "Count difference". Name the export revision there: the first seven characters of the commit under review.

The check reads `expectedPageCount` from the default branch. A change to it in the Export pull request does not count, and fails the check. If the count is wrong, correct it with a pull request of its own and merge that first.

After this merges, you cannot change which pages belong to the group.

### Replace an export under review

While the pull request is open, start the export again and name the pull request's newest commit:

```bash
gh workflow run import-export.yml -f replace-revision=<full commit id>
```

Give all 40 characters. This prints them:

```bash
gh pr view <number> --json headRefOid --jq .headRefOid
```

The workflow compares the commit only after it has exported the pages. If you gave a short id, or the pull request has moved on, the run fails at the end and publishes nothing. Otherwise its summary gives you two lines to update in the pull request's text: the export revision and the fingerprint. Earlier approvals no longer count.

If you had accepted a difference in the page count, explain it again under "Count difference" with the new export revision. The old explanation does not cover the new export.

## Export from a repository

For groups whose `exportSource` is `repository` or `both`.

This reads one Git repository at one commit and publishes short **facts** about it. Each fact cites the path, commit and lines that support it.

- **A fact says what the repository contains.** It does not say that the code runs in production, or that anyone should copy it.
- **No source file is copied.** The group repository holds only facts and citations.
- **What was not found is published too.** Each of 13 topics, such as storage or security, gets at least one fact, or a **gap** that says what was examined.

You need your own read access to the source repository, through the Git sign-in already on your machine. Nobody gives the tool a token.

Ask your agent: "Run the `repository-export` skill." It runs the commands below, drafts the facts and asks you to decide. Do not let the agent open or clone the source repository itself. The command checks each file for secrets before the agent sees it.

### Choose what to read

```bash
node scripts/repository-export.mjs survey
```

This lists the top-level folders, with their file types and last change. It reads no file's content and changes nothing. Use it to write the path rules in `repository.paths`, by pull request:

```json
"paths": [
  { "include": "docs/" },
  { "include": "compose.yml" },
  { "include": "src/" },
  { "include": "wiki/", "reviewed": true },
  { "exclude": "src/abandoned/", "reason": "The mobile module was never shipped" }
]
```

- `*` and `?` stay inside a folder, `**` crosses folders, and a trailing `/` means everything below.
- Leave out what your investigation found misleading. Each exclusion needs a reason.
- Add `"reviewed": true` only for documents that people have reviewed. They then rank as the best evidence. Accepted decision records already do.
- A rule that matches nothing stops the export.

### Work through it

1. **Start.** The agent runs `preflight`, then `start`. From then on, the run stays at one commit. The report lists what was left out and why, including files in which a secret is suspected. It never shows the value. Tell the repository's owners about those files.

2. **Decide on the facts.** The agent takes a batch of files at a time, best evidence first, and drafts facts. For each fact you say:

   | You say | What happens |
   | --- | --- |
   | Accept | The fact will be published. |
   | Reword, merge, split or add | The result is checked, and counts as accepted. |
   | Drop, with a reason | The fact goes. |

   Read the wording yourself, because no tool can judge it. "The compose file declares a PostgreSQL 16 container" is a fact. "Production uses PostgreSQL" is not. "All services must use the broker" is advice, so reword it or drop it.

3. **Keep disagreements.** When two files disagree, keep both facts and ask the agent to record the disagreement. Nobody has to choose.

4. **Confirm what you can.** If someone who knows the system has checked a fact, give the agent an `https` link to where they said so. Do this last, because rewording a new fact removes its confirmation. A fact that nobody confirmed is published with a note that says so. That is normal.

5. **Answer every topic.** When all files are read, each topic without a fact needs a gap, such as "The compose file and the scripts in ops/ were read; none mentions a backup." A gap may not claim that the system lacks something.

You can stop at any time. Every decision is saved in your clone at once, and the skill carries on from there next time. Until you publish, the work exists only in that clone, so nobody else can carry it on.

### Publish and review

When you say so, the agent runs `publish`. It opens the Export pull request from the branch `import/repository-export`. Nothing leaves your machine before that.

Read the `import-gate` summary. It shows the commit, the totals, the disagreements, the gaps, what no path rule matched, and every file that was not exported. The pull request's text shows the same, but shortens long lists.

Follow some facts to their lines in the source, and record what you checked. Then approve and merge.

To act on review comments, ask the agent to carry on from the pull request. It makes the changes, and replaces the version under review only when you say so. Earlier approvals no longer count.

If the group has both Confluence and a source repository, each has its own pull request, in either order. The second one completes the Export phase.

## Export from a division

For groups whose `exportSource` is `division` or `confluence-and-division`.

A **division** is a repository that collects the vocabularies of several systems. It can also publish what each system's own knowledge graph says about that system. This export turns that, for your one system, into facts in `content/_repository/`.

- **Nobody reads the system's repository again.** You need read access to the division only.
- **The facts have fixed wording.** They say what the system's repository declares or contains, and not what runs in production.
- **All facts are on one topic,** "The system and its parts". Every other topic gets a gap.
- **The facts are for readers and architecture catalogs.** Vocabulary and Graph never use them, and `import-gate` fails a pull request that tries.

### Run it

Ask your agent: "Run the `division-export` skill." Or run the commands yourself:

```bash
node scripts/division-export.mjs preflight
node scripts/division-export.mjs export
```

`preflight` names any missing setting. `export` reads the division's default branch, and opens an Export pull request from the branch `import/division-export`. To read another point, add `--commit <branch, tag or commit>`.

### Review it

Read the **Warnings** section first. It lists anything unusual, such as a missing sign-off or old evidence. Then check that the division line names the commit and the system you meant. Your approval allows these facts to be shown to everyone who can read the group repository. It does not judge the system's design.

In a `confluence-and-division` group, this pull request leaves the Export sub-issue open. The Confluence export closes it. Either can merge first.

### When the group is more widely visible than the division

If more people can see the group repository than the division, the export may stop. It goes on by itself when the system's own repository is at least as visible as the group. Otherwise, ask the system's owner whether they agree to the wider readership, and give a reference to their answer:

```bash
node scripts/division-export.mjs export --readers-approved <reference>
```

The reference is kept, and shown in each later pull request.

## Vocabulary

The vocabulary is a list of terms, each with one agreed definition and the evidence for it. It needs a finished Export phase. In a `division` group there is nothing to work from until a Confluence export is added.

Ask your agent: "Run the `import-vocabulary` skill." It proposes, and you decide.

1. **Check.** The skill makes sure that the Export phase is done and `modelApprovalReference` is set. It also compares your namespace with the divisions you plan to join. This check is advice only.
2. **Work in batches.** The agent reads some pages or facts, and proposes terms with a definition, other names in use and the evidence.
3. **Decide.** Ask the agent to merge, split, rename, drop or accept terms. Accept a term only when you agree with it, and say why.
4. **Settle double meanings.** When the evidence uses one term in two ways, the agent shows you both. You cannot accept the term until you decide, or put the question off.
5. **Note questions.** The agent can record a question to follow up, with what prompted it and why it matters.
6. **Reuse the source's terms.** If a source repository has its own ontology that already defines a term, accept it as a reused term. Your vocabulary then points to that definition. You cannot define another term with the same name.
7. **Decide about Graph,** if your group has that phase. The agent asks and records your answer:

   ```bash
   node scripts/import-vocabulary.mjs graph-plan --value planned
   ```

   Use `skipped` if you do not want a graph. With `planned`, the Vocabulary pull request passes only if the primary division publishes its list of relationship names.
8. **Publish.** When you say so, the agent writes `docs/ontology.ttl` and `docs/ontology.md`, checks them and opens the Vocabulary pull request. If a check fails, it opens nothing and tells you what to settle.

You can stop at any time. The next session carries on from what is saved. Until you publish, that exists only in your clone.

Any term that was already in `docs/ontology.ttl` when the group was set up stays there.

If you skipped Graph, run this from the updated default branch after the Vocabulary pull request merges. It closes the Graph sub-issue, so that Join can go ahead:

```bash
node scripts/import-graph.mjs close-skipped
```

## Graph

This phase is optional, and only for groups with the `full` scope. The graph is a set of statements that each link two of your terms, such as "Billing depends-on Ledger". The commands call a statement a claim.

It needs a merged vocabulary, `graph` set to `planned`, and a **primary division**. That is the first repository in `divisions`. A claim may use only the relationship names on that division's list.

Ask your agent: "Run the `import-graph` skill."

- **Accept a claim** by giving your reason, your confidence (`high`, `medium` or `low`) and why, and what kind of evidence each citation is: `firsthand`, `documentation` or `inference`. Each claim cites exact lines or facts.
- **Settle conflicts.** When claims disagree, the agent records it. You cannot accept them until you decide, or put the question off.
- **When a relationship name is missing,** the agent drafts a proposal file. Send it to the division as a pull request from a fork. The claim waits until the division accepts the name.
- **When a claim holds only under some condition,** such as "during disaster recovery", keep the condition. The graph cannot show conditions yet, so the claim is recorded but held out of the graph.

Claims that wait do not stop the others. When you say so, the agent publishes the accepted ones and opens the Graph pull request, which also lists those that wait.

Publishing first runs the ontology kit's own check. If it fails, no pull request is opened. The report says why. Correct the claims with the agent, then publish again. Do not edit the graph's files by hand.

After a graph is published, a pull request that changes a file in `content/` by hand must also update the graph's record of that file. The ontology kit's check enforces this. The repository export does it for you.

## Join

Join publishes your vocabulary to each division in `divisions`. It is only for groups with the `full` scope. It needs a merged vocabulary, and a graph that is either published or skipped.

> Join has not yet passed live acceptance. It is built and tested, but not yet proven against a real division.

Ask your agent: "Run the `import-join` skill." Its steps are:

1. **Prepare.** This checks your namespace against each division, then writes `.division-ontology.json`:

   ```bash
   node scripts/import-join.mjs prepare
   ```

   If another repository already uses an overlapping namespace, it writes nothing and names the clash. If a division cannot be read, the check stays `pending`. Run `node scripts/import-join.mjs check` later.

2. **Open the Join pull request.** First put the file on a branch of its own:

   ```bash
   git switch -c import/join
   git add .division-ontology.json
   git commit -m "Import: Join"
   git push -u origin import/join
   ```

   Then copy the template `.github/PULL_REQUEST_TEMPLATE/join.md` to a file outside the repository, and fill it in. It ends with an `AI-Fingerprint` line. Work the value out after your last commit:

   ```bash
   git fetch origin
   git diff "$(git merge-base origin/main HEAD)" HEAD | shasum -a 256 | cut -c1-12
   ```

   On Linux, or in Git Bash on Windows, use `sha256sum` in place of `shasum -a 256`. Then open the pull request with your text:

   ```bash
   gh pr create --title "Import: Join" --body-file <the file you filled in>
   ```

3. **Ask a repository administrator to act.** This prints what they must do for each division:

   ```bash
   node scripts/import-join.mjs actions
   ```

4. **Check the result** after the pull request merges and the divisions have next updated:

   ```bash
   node scripts/import-join.mjs status
   ```

   When every division shows the group as `current`, it closes the Join sub-issue. Otherwise it lists those that do not. Run it again later. It never waits.

If your vocabulary only reuses terms from a source repository, there is nothing to join. That repository can join the division itself.

## Keep it current

Nothing runs on a schedule. You decide when to export again.

### Add a Confluence page found later

You can add a page without reviewing the others again, if the group's selection already covers it: it is in a selected space, below a selected root page, or matched by the query.

1. Ask the Confluence administrators to close the page for edits, and to count the current pages again.
2. By pull request, set `frozenAt` to the new time and `confluence.expectedPageCount` to the new count. Merge it.
3. Run the export again and merge its pull request. Pages that did not change keep their files.
4. Run the `import-vocabulary` skill again. It offers only the new page. The earlier Vocabulary pull request must be merged or closed first.

Adding a page to the graph or to Join is not covered.

### Export the source repository again

See how far behind you are:

```bash
node scripts/repository-export.mjs status
```

It shows the approved commit, the newest one, and how many files were added, changed or removed. To export again, run the `repository-export` skill. It reads only what changed.

| What happened in the source | What happens to the fact |
| --- | --- |
| Its lines are the same, even if they moved | It stays, and its citation is updated. |
| Its lines changed or went | It is marked superseded, and you can add a replacement. |
| Its file is no longer selected | It is marked superseded. |

To change the path rules or the revision, edit them in your clone just before you start the export, and do not commit them. The export's pull request carries the change. No other pull request may make it. The source repository's address can never change.

### Decide what came back

A change in the source can affect terms and claims that you accepted. After the Export pull request merges, run the `import-vocabulary` skill, and `import-graph` if you have a graph. They show returned items first, with the reason:

| Decision | Use it when |
| --- | --- |
| Confirm | It still stands on its present evidence. |
| Amend | It needs another name, definition or wording. |
| Reuse (terms only) | The source now defines the term too, and yours should give way. |
| Drop | Nothing supports it any more. |

The published version stands until you decide. If a term has to go but a claim uses it, drop the claim first, in a Graph pull request that merges before the Vocabulary one.

### Correct, confirm or withhold a fact from a repository

Ask the agent. Each change is published in an Export pull request, and needs no change in the source.

- **Correct** a fact that is wrong. Give the reason, and a replacement if there is one. Terms and claims that rest on it come back to you.
- **Confirm** a fact, with a link to the record.
- **Withhold** a text in which you found a secret. A notice takes its place. The value is still in the group repository's Git history, so ask the source repository's owners to replace the secret.

A published fact is never reworded in place.

### Export from the division again

Update your clone, then run `export` again, usually after the division publishes new evidence:

```bash
node scripts/division-export.mjs export
```

If nothing changed for your system, it says so and opens no pull request. If the division repository moved, name the new one with `--repository <owner/name>`, and add `--source-id <id>` if the system's id changed.

### Correct, confirm or leave out division evidence

| You want to | Run |
| --- | --- |
| Say that a fact is wrong | `node scripts/division-export.mjs correct --fact F3` |
| Record that someone who knows the system confirmed a fact | `node scripts/division-export.mjs confirm --fact F3 --record <https link>`. A link to a chat message works too; the command writes an `@` or a bracket in it as its escape, which leads to the same place. |
| Leave out a misleading file | `node scripts/division-export.mjs exclude --path <path>` |
| Use that file again | `node scripts/division-export.mjs include --path <path>` |

Each command opens an Export pull request, or updates the one that is open. Later exports remember the decision.

**A reason helps, but you can leave it out.** Add `--reason "<why>"` to `correct` or `exclude`. Without one, the facts say "No reason given." and the pull request warns the reviewers. To add a reason later, run the same command again with `--reason`. For a correction, do that before the pull request merges.

**Reviewers see who to ask.** That is your GitHub account, unless you add `--ask "<name>"` with another account or a team. Everyone who can read the group repository can see the name. Nobody is notified.

**You can make several decisions before you merge.** Each one joins the decisions already in the open pull request. A new `export` keeps them too. The command stops and changes nothing if a decision contradicts one that is under review.

To drop a decision before it merges:

- For a file you left out, run `include`.
- For a correction or a confirmation, close the pull request. Then give the decisions you still want again.

If the command stops because someone else pushed to the pull request, it offers `--replace <head commit>`. That starts again from the default branch and **drops every decision in the open pull request**. Write them down first.

When a fact is wrong, tell the system's owners too, because the mistake is in their knowledge graph.

## Work without GitHub

For a trial, you can run Export and Vocabulary on one machine. The [README](../README.md#local-trial) shows how to set that up. `"localMode": true` in `confluence-import.json` turns it on for the group. The commands then commit to local branches, push nothing and open no pull request. The result is for inspection, and nobody has approved it.

- **Repository export.** `repository.url` can be a path on your machine. `publish` commits to `import/repository-export`. Check that branch out before you run Vocabulary, or before you export again:

  ```bash
  git switch import/repository-export
  ```

- **Division export.** `divisionEvidence.repository` is the path of a clone of the division, relative to the group's clone. `export` reads the published facts from the branch that the clone has checked out, whatever its name, and commits to `import/division-export`. See the result with `git diff main...import/division-export`, with your branch's name in place of `main`. The report names the file that holds the pull request text the export would have. To correct, confirm or exclude something, first merge that branch into yours.
- **Confluence export.** `confluence.site` must be on your own machine, and `confluence.auth` must be `none`. Set `signOffReference` and `frozenAt`, run `node scripts/confluence-export.mjs`, and commit `content/`.
- **Vocabulary.** `publish` commits to `import/vocabulary`. For a later round, stay on that branch. Each entry in `divisions` is the path of a clone of that division.

Graph, Join and tracing with `import-handoff` need GitHub.

## Read and cite the results

You need only read access to the group repository. `READING.md` in that repository describes the files in more detail.

| What | Where | How to cite it |
| --- | --- | --- |
| A Confluence page | `content/<SPACE>/…` | Its `url` and `version`, from the top of the file |
| A fact | `content/_repository/` | Its id, such as `F12`, with the path, commit and lines it cites |
| The vocabulary | `docs/ontology.md` | The term's name, and the commit you read |
| The graph | `docs/source-knowledge-graph/README.md` | The statement, and the commit you read |

Keep these in mind:

- A page file is a copy from a point in time. The page in Confluence may have changed since.
- A fact says what a repository contained or declared at one commit. It is not advice, and it does not show that something is in use.
- A fact marked "Superseded" is kept only for the record. Do not cite it.
- A gap says what was examined. It does not prove that the system lacks something.
- `content/manifest.json` and `content/_repository/manifest.json` list what was not exported, and why.

With a clone, Node.js and `gh`, you can trace anything to its source and its approval:

```bash
node scripts/import-handoff.mjs --path content/manifest.json
node scripts/import-handoff.mjs --term <name>
node scripts/import-handoff.mjs --claim <id>
node scripts/import-handoff.mjs --fact F12
```

`--path` takes a path in the repository, or the file's full path inside the clone. A file that the revision does not hold, such as a page that a later export removed, is not described: name a revision that holds it.

Add `--revision <commit>` to look at an earlier version. Except for `--claim`, which always prints JSON, add `--json` for output that a program can read.

If the evidence for a term has changed since it was approved, the trace says so.

## For domain experts

The owner team may ask you whether a fact or a term matches the system you know. You do not need to run anything.

- If it is right, say so in a comment where the team asks, such as on the phase's sub-issue. The team can link a fact to your comment, and the fact then shows that it was confirmed.
- If it is wrong, say what is wrong. The team corrects it.

## For division stewards

Stewards look after a division repository.

- **Joining.** A group in your own organisation joins when an administrator gives your division's app read access to it. A group in another organisation asks you to register it. The request may include relationship names to add to its entry in `sources.json`.
- **Relationship names.** Groups propose new names as pull requests to your list. Their claims wait until you decide.
- **Terms.** You receive a group's own terms. Terms that it only reuses from a source repository are pointers, and are not listed.
- **Evidence exports.** A division export reads `dist/usage.json` and `dist/catalog.json` at one commit, with the member's own access. It never writes to your repository, and uses only the records of the one system it names. If it refuses the file and names a place in it, rebuild `dist/`.

## For source repository owners

- **Your repository is never written to.** The export makes no commit, branch, issue or comment there.
- **Give read access** to the owner team members who run the repository export or check its facts. It needs nothing else, and no token.
- **Secrets.** A file or record in which a secret is suspected is left out. If the owner team tells you about one, replace that secret.
- **Your own ontology.** If your repository has one, its terms are reused and not redefined. If it cannot be read, the repository export stops until you correct it.
- **Division evidence.** It is published only if you agreed to publish usage in the division. If you withdraw that, the next export marks every fact as superseded. If the group is more widely visible than the division, you may be asked to agree to the wider readership.

## When something stops

Read the last report, or the last line that was printed. It usually names the problem and the next step. These are the most common stops:

| What you see | What to do |
| --- | --- |
| Settings listed as affected, or `… is empty in confluence-import.json` | Set each one in `confluence-import.json` by pull request, then update your clone. |
| `The Export pull request has not merged` | Finish the Export phase first. If it has merged, check that the Export sub-issue is closed. |
| The namespace check reports `failed` before you have accepted any term | It has found terms that came with the group's set-up. Publishing moves them to your namespace. Act only if it also names a clash with a division. |
| `The RelationshipMasterList is unavailable` | Check the first entry in `divisions`, and your access to it. That repository must publish `relationships/master-list.json`. |
| `Your own Git access cannot read …` | Check your Git sign-in, then ask the source repository's owners for access. |
| `… matches no path`, or `… is not a branch, tag or commit` | Correct that path rule or revision. |
| `The run is not finished` | Finish each item it lists, then publish again. |
| `… pull request … is open` or `is still open` | Finish that review first. For an Export pull request, you can replace the version under review instead. |
| `… holds an earlier …` when you publish or start | Switch to the branch it names and publish there. If that branch's pull request has merged, delete your local copy with `git branch -D <branch>`. |
| `… is not readable JSON` from Vocabulary or Graph | Give the file's path relative to the repository's root, even if it is outside it. |
| `A secret is suspected …` | Take the value out of the text it names. Never repeat the value. |
| `Could not read the division repository …` | Check your Git and `gh` sign-in, then ask the division's stewards for access. |
| `cannot tell which GitHub repository this is` | Set the environment variable `GITHUB_REPOSITORY` to `<owner>/<name>` and run the command again. |
| `import-gate` fails | Its summary on the pull request names each problem. |

The [runbook](runbook.md#other-problems) covers more.
