# Knowledge Harvester

Knowledge Harvester moves what your organisation already knows about a system into Git, with a human review at every step. It exports a set of Confluence pages, or short cited facts about a code repository, into a repository of their own. From those it helps you agree a vocabulary (the terms your team uses, each with one definition) and, if you want one, a knowledge graph (statements that link those terms, each citing its evidence).

**Who may use it.** Any noncommercial use is free, under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). A company needs a commercial license from Pencils Down Consulting, even if it only makes internal use of the tool. Ask at <https://pencilsdown.consulting>.

Some words used throughout:

- A **group** is one set of knowledge that is imported together, usually everything about one system or subject.
- The **group repository** is the Git repository that holds the result. Each group has its own.
- The **operator** sets the group repository up, from a clone of this repository.
- The **owner team** is the GitHub team that runs the import in the group repository, decides what is accepted and approves each step. It never needs this repository.

Operator and owner team are roles. One person can hold both, but nobody can approve their own pull request, so the owner team needs at least two members.

Website: <https://jamiemitchellconsultants.github.io/knowledge-harvester/>

## What you need

For the operator:

- [Node.js 24](https://nodejs.org) or later, and Git.
- The [GitHub CLI](https://cli.github.com), `gh`, signed in with the `repo`, `workflow` and `read:org` scopes.
- An AI coding agent that reads skills, such as Claude Code or GitHub Copilot. A skill is a set of instructions the agent follows. You can also run every command by hand.
- The `/init-repo` baseline, version 2.3.3 or later, from the public [`pencils-down`](https://github.com/jamiemitchellconsultants/pencils-down) plugin. You apply it to the group repository during set-up. It adds, among other things, the ontology kit that checks the vocabulary.
- For the `full` install scope only, a clone of [`ontology-kit`](https://github.com/jamiemitchellconsultants/ontology-kit).

For each group:

- An empty GitHub repository in an organisation, and an owner team in that organisation.
- A recorded approval to copy the content into the group repository, called the sign-off. Set-up does not start without a reference to it.
- For Confluence, a Confluence Cloud site and a service account token that can read the pages.

There are no packages to install. The tool uses only what Node.js provides.

## Quick start

1. Clone this repository:

   ```bash
   git clone https://github.com/jamiemitchellconsultants/knowledge-harvester.git
   cd knowledge-harvester
   ```

2. Open the clone in your agent and ask: "Run the `confluence-import` skill." The skill has this name whatever you export from. It asks for the group's details, runs the commands below and shows you each result.

3. When it reports that the group is ready, give the owner team the [user guide](docs/user-guide.md).

To do the same by hand, write an inputs file as the [runbook](docs/runbook.md#inputs-file) shows. Keep that file and the clone of the group repository outside this clone. Then run these from the root of this clone:

```bash
INPUTS="<path to the inputs file>"
REPO="<owner>/<group repository>"
CHECKOUT="<path to a clone of the group repository>"

node bootstrap/confluence-import.mjs preflight --inputs "$INPUTS"
# Now apply the /init-repo baseline in the group clone (runbook, "Set up a new group").
node bootstrap/confluence-import.mjs install --checkout "$CHECKOUT" --inputs "$INPUTS" --scope first-release
node bootstrap/confluence-import.mjs issues --repo "$REPO" --checkout "$CHECKOUT"
node bootstrap/confluence-import.mjs settings --repo "$REPO" --inputs "$INPUTS"
node bootstrap/confluence-import.mjs check --repo "$REPO" --inputs "$INPUTS" --checkout "$CHECKOUT"
```

`settings` shows every GitHub change first, and makes them only if you type `yes`.

The `--scope` option decides which phases the group gets. You can widen it later, but never narrow it.

| Scope | Phases |
| --- | --- |
| `first-slice` | Export |
| `first-release` | Export and Vocabulary |
| `full` | Export, Vocabulary, Graph and Join. `install` also needs `--kit <path to the ontology-kit clone>`. |

## The four phases

The owner team works through these in the group repository. Each phase has its own reviewed pull request. A required check, `import-gate`, fails a pull request that comes too early or does not meet its phase's rules.

1. **Export.** Copies the pages, or the facts about a code repository, into `content/`. A manifest lists every selected item and what happened to it.
2. **Vocabulary.** The agent proposes terms from the export. The team accepts, changes or drops each one. The result is `docs/ontology.ttl` and a readable `docs/ontology.md`.
3. **Graph** (optional). The agent proposes statements that link two terms. Each one cites the exact lines it rests on.
4. **Join.** Publishes the vocabulary to one or more divisions, so that others can find it.

Afterwards the group repository stays in use and changes by pull request. A reader can trace any page, fact, term or graph statement back to its source and its approval with one command.

## Export sources

You choose what a group exports from when you set it up.

| `exportSource` | What it reads |
| --- | --- |
| `confluence` | Pages from a Confluence Cloud site |
| `repository` | A Git repository of an existing system. It publishes short facts that cite a path, commit and lines. It copies no source file. |
| `both` | Confluence pages and a source repository |
| `division` | What a division already publishes about one system, as facts. Nobody needs access to that system's repository. |
| `confluence-and-division` | Confluence pages and what a division publishes |

You can add a source to a Confluence group or a `division` group later. You cannot remove one, and a group never combines division evidence with a repository export.

Facts from a division are for readers and architecture catalogs. Vocabulary and Graph never use them.

## Graph and Join

These two phases need more than this repository. Both come only with the `full` scope.

- **Graph** needs a primary division. A division is a repository that collects the vocabularies of several systems, and the primary one is the first that the group names. Graph statements may use only the relationship names on that division's list.
- **Join** needs at least one division to join. You can make one from the public [`division-ontology`](https://github.com/jamiemitchellconsultants/division-ontology) template: <https://github.com/jamiemitchellconsultants/division-ontology>.

Join has not yet passed live acceptance. It is built and tested, but not yet proven against a real division. Export, Vocabulary and Graph do not depend on it.

## Local trial

You can try Export and Vocabulary on one machine with no GitHub set-up. The easiest trial reads a Git repository that you already have. The result is for inspection only, because nobody has approved it.

1. Beside your clone of this repository, make a group repository with a local remote, and install the ontology kit in it:

   ```bash
   cd ..
   git clone https://github.com/jamiemitchellconsultants/ontology-kit.git
   git init --bare -b main trial-remote.git
   git clone trial-remote.git trial-group
   node ontology-kit/bin/install-ontology.mjs --target trial-group
   ```

2. Save this as `trial-inputs.json` in the same folder. Point `url` at your repository. A relative path starts at `trial-group`. Set `paths` to folders or files that your repository has: a rule that matches nothing, such as `docs/` where there is no such folder, stops the export.

   ```json
   {
     "repo": "local/trial-group",
     "signOffReference": "local trial",
     "ownerTeam": "local/trial-team",
     "config": {
       "exportSource": "repository",
       "localMode": true,
       "group": { "name": "Trial", "slug": "trial" },
       "namespace": "https://example.com/trial#",
       "modelApprovalReference": "local trial",
       "investigationReference": "local trial",
       "repository": {
         "url": "../my-system",
         "revision": "HEAD",
         "paths": [{ "include": "docs/" }]
       }
     }
   }
   ```

3. Install the tooling, then open `trial-group` in your agent:

   ```bash
   node knowledge-harvester/bootstrap/confluence-import.mjs install --checkout trial-group --inputs trial-inputs.json --scope first-release
   ```

4. Ask the agent to run the `repository-export` skill. The [user guide](docs/user-guide.md#work-without-github) says how to go on to Vocabulary.

A local Confluence trial needs a server on your machine that answers like Confluence, which this repository does not include. Set `confluence.auth` to `none` for it. That setting works only for a site on `localhost`, `127.0.0.1` or `[::1]`.

## Upgrading

Everything a group needs is copied into its repository, so a new release here changes nothing there until you upgrade it. Pull this clone, and update the group clone to its newest default branch. Then:

```bash
git pull
node bootstrap/confluence-import.mjs upgrade --checkout "$CHECKOUT" --dry-run
node bootstrap/confluence-import.mjs upgrade --checkout "$CHECKOUT"
```

The dry run shows what would change. The second command pushes a branch, `import/tooling-upgrade`. Open a pull request from it. An upgrade never touches the group's content, vocabulary or graph. See the [runbook](docs/runbook.md#upgrade-the-tooling).

## Problems and suggestions

First look in the [runbook](docs/runbook.md) (operator) or the [user guide](docs/user-guide.md#when-something-stops) (owner team). If that does not help, [open an issue](https://github.com/jamiemitchellconsultants/knowledge-harvester/issues). Leave out anything private: page content, repository names and tokens.

Pull requests are turned off. This repository is a published copy, and each release replaces its files. Please describe your suggestion in an issue instead.

## About the code

- `bootstrap/` is the operator's command.
- `tooling/` is what gets copied into group repositories.

Comments and messages mention ids such as `B12`, and numbered decision records. They refer to internal design records that are not published. You do not need them to use the tool.

## License

Copyright 2026 Pencils Down Consulting. The code is available under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). You may use, change and share it for any noncommercial purpose. A company needs a commercial license, even for its own internal use: ask at <https://pencilsdown.consulting>.

The tooling copied into a group repository keeps this license and carries a notice that says so. The license does not cover the group's own content, such as its pages, vocabulary and graph.
