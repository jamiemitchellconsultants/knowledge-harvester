# Reading this repository

This repository holds one import group: content exported from Confluence, from a source Git repository or from both, and the vocabulary, and the graph if there is one, drawn from it. On GitHub, the group's owner team reviews each in a pull request; a group run locally, without GitHub, has no such review. This note says where each is, how to cite it and how far a file can be taken as complete. It describes what the import tooling writes; it is not a format promise.

Bootstrap maintains this file, and an upgrade of the import tooling replaces it, so a change made here will be lost. Put anything particular to this group in the README instead.

## Exported Confluence pages

- Each exported page is a Markdown file at `content/<space key>/<page id>-<slug>.md`, where the slug is made from the page title. Blog posts are under `content/<space key>/blog/`. Footer comments, when the export was set to include them and the page has any, are in a file beside it whose name ends in `.comments.md`, and `totals.comments` in the manifest counts them. Inline comments are not exported. Copied attachments are under `content/<space key>/attachments/<page id>/`. A file's name there can differ from the attachment's name in Confluence, because characters that a Windows checkout cannot hold become `_` and two names that would be the same file are told apart with `-2`, `-3` and so on; the manifest gives each attachment's `path`.
- `content/manifest.json` is the record of what was exported. It has one entry for every item that was selected, with its outcome (`exported`, `failed`, `excluded` or `unsupported`), the reason for any outcome other than `exported`, and the path of each exported file. Its `totals` count each outcome.
- The front matter at the top of a page file records the original page: `confluencePageId`, `title`, `space`, `version` (the version that was exported), `url` (the page's address in Confluence), `ancestors` (the ids of the pages above it, top first), `lastModifiedAt` (when that version was last changed; left out when unknown), `exportedAt` (when the export that last changed this file ran) and `sourceHash` (a hash of the page's Confluence storage format as exported, not of this file).
- To cite a page, give its `url` and `version`.
- A backslash before a character such as `*`, `_`, `<`, `[` or a `#` at the start of a line is not part of the page's text. The export puts it there so that Markdown shows the character as it was typed in Confluence. Text inside a code block or a code span has none.

## Content exported from a source repository

If this group draws on a source Git repository, everything exported from it is under `content/_repository/`. No source file is copied.

- Topic pages are named after their topic and a number, such as `security-01.md`. Each fact on them has an id such as `F12` and cites the path, the full commit and the lines in the source repository that it rests on. Each page says that it is evidence of what the source repository contained or declared at that commit, not a recommendation. A fact marked "Superseded" is kept for the record and is no longer current; cite one that is not. Text suspected of holding a secret is withheld and replaced by a notice.
- `content/_repository/manifest.json` is the record of what was read: the source repository, the commit it was read at, the path rules, and an outcome for every matched path, with the reason for any outcome other than `exported`.
- To cite a fact, give its id with the path, commit and lines it cites.

## The reviewed vocabulary and the graph

- The vocabulary is the ontology at the path that `ontologyPath` in `ontology.config.json` names, with its Turtle source beside it under the same name ending in `.ttl`. The record of its review, with the limitations found and how ambiguities were resolved, is `import/decisions/vocabulary.json`.
- The graph, if this group has one, is in the folder that `sourceGraph.root` in `ontology.config.json` names: `docs/source-knowledge-graph/` unless it was changed. The record of its review is `import/decisions/graph.json`. Claims that were held back are not part of the graph.
- The repository's set-up can put a file at the vocabulary's path, or files in the graph's folder, before either is reviewed. A decision record is written only by its import phase, so if `import/decisions/vocabulary.json` or `import/decisions/graph.json` is missing, there is no reviewed vocabulary or graph.

## Tracing a file, term, claim or fact

In a group repository on GitHub, `node scripts/import-handoff.mjs --path <file>`, `--term <name>`, `--claim <id>` or `--fact <id>` leads from an approved file, term, claim or fact to its source and to the pull request that approved it. It needs Node 24, git and the GitHub CLI with access to this repository. A group run locally, without GitHub, cannot trace this way: it has no pull requests, and its export and vocabulary are for inspection and have not been approved.

## Content may have changed since the import

This repository stays living and is changed by pull request. A file under `content/` may have been edited since it was exported, so it need not match the Confluence page or the source lines it came from; its front matter describes what was exported, unless it was edited too. The file's Git history shows what changed since, and in which pull request. The Confluence page or source repository may also have changed since the export.

## How gaps show

- In a page file, `[unconverted: <name>]` marks Confluence content that could not be converted to Markdown, where `<name>` is the macro or element. `content/manifest.json` lists each one under the page's `placeholders`, with its line.
- An attachment over the export's size limit is not copied. `content/manifest.json` lists it under the page's `attachments` with the outcome `attachment-skipped`, its address in Confluence and the reason. If an attachment cannot be copied, the page's outcome is `failed`: it has no page file, and none of its attachments are kept.
- An item whose outcome is `failed`, `excluded` or `unsupported` has no page file.
- Formatting the export does not convert, such as strikethrough, underline and colour, is dropped without a marker, so struck-out text reads as ordinary text.
- A topic in `content/_repository/` that has no fact says what was examined. Not finding something there is not proof that the system lacks it. `content/_repository/manifest.json` also lists evidence that disagrees, paths no rule matched, grouped by area, and the kinds of evidence no path had.
- Each import phase pull request is opened with an "Approval scope" section saying what its approval covers and what it does not, and `--path` reports a phase pull request that does not state it.
