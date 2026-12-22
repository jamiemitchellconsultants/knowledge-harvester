---
name: import-vocabulary
description: Use when the owner team extracts the reviewed vocabulary from the approved export in content/, which holds exported Confluence pages, facts from a source repository, or both, working through them in batches, proposing terms with their evidence, applying the team's steering and recording ambiguities and follow-up questions.
---

# Import vocabulary

You read the exported pages, and the facts that a repository export published, and draft term proposals. The helper `scripts/import-vocabulary.mjs` enforces every rule, and the owner team decides. Run each command from the repository root. Each prints JSON. Exit code 1 means the helper refused the input; read its message, fix the input and try again. Exit code 2 means stop and tell the team.

Never edit `import/vocabulary-progress.json` by hand. Every change goes through the helper, which saves it after each command.

## 1. Check that extraction may start

```
node scripts/import-vocabulary.mjs preflight
```

If `ready` is false, show the team each `missing` item and stop. Do not open any file in `content/` until preflight passes.

If preflight prints a `note`, show it to the team. In a group with division evidence, `content/_repository/` is never evidence for a term or a claim, and the gate fails any that cites it. When the division evidence is the group's only export, there is nothing to work from until a Confluence export is added.

Before the first session, check the group's namespace against the target divisions' published catalogs:

```
node scripts/import-vocabulary.mjs namespace-check
```

The check is advisory and reserves nothing. If it reports a clash, show it to the team. They choose another namespace in `confluence-import.json`, or agree it with the division stewards. If it says availability is unchecked, tell the team that no target divisions are configured.

## 2. Pick up where the last session left off

```
node scripts/import-vocabulary.mjs resume
```

Show the `markdown` to the team. When terms are returned for review, decide those first, as section 3 describes. Then go through the open questions and open ambiguities, and the proposals awaiting review.

## 3. Terms returned for review

A later export of the source repository can return a term that the team accepted: a fact it rests on was superseded, or the source's own ontology changed. The published term stands until the team decides. `next-batch` refuses while terms wait. Add `--skip-returned` only when the team says it wants to put them off.

1. List them:

   ```
   node scripts/import-vocabulary.mjs returned
   ```

2. Show the team each term with its definition and, for each cause:
   - the `reason`, the old `fact` and any `replacementFacts`;
   - for `source-term-changed`, the source's `current` and `earlier` descriptions. When `current` is missing, point to the file in the source that `path` names.
3. Apply only the decision the team gives, with the team's own words. Write one operation to a JSON file and run `steer --file op.json` for each:
   - `{"op":"confirm","id","rationale"}`: the term stands on its current evidence. The replacements take the place of the superseded facts. Add `"supportingPages"` when it should rest on other facts or pages. A reused term takes the source's new definition.
   - `{"op":"amend","id","rationale","canonicalName","definition"}`: as confirm, with a new name, a new definition or both. With a definition, a reused term becomes one of the group's own.
   - `{"op":"reuse","id","rationale"}`: for a term that the source now defines too, the group's own gives way to a reference to the source's.
   - `{"op":"drop-returned","id","reason"}`: the term goes from the vocabulary.

A term with no current evidence cannot be confirmed as it is. A term that the source dropped, or now defines under the same name, cannot be confirmed at all, and no vocabulary can be published until it is decided. An id such as `term:Depot` is a name in the vocabulary that no record explains: drop it, or reuse the source's with `supportingPages`. When a published claim uses the term, the helper names the claim, which has to be dropped with `import-graph` first, in a Graph pull request that merges before this vocabulary.

The decisions are published like any others, with `publish`.

When `git pull` stops because `import/vocabulary-progress.json` has unpublished work, keep the version in this checkout. The next command finds what the export returned.

## 4. Work through the pages in batches

Repeat until `next-batch` returns an empty list:

1. Take the next batch:

   ```
   node scripts/import-vocabulary.mjs next-batch --size 10
   ```

2. Read each page in the batch. Draft proposals only from what the pages say. Each proposal needs:
   - `canonicalName` in PascalCase;
   - a `definition`;
   - the `synonyms` the pages use;
   - its `supportingPages`, each `{ "path": "content/…", "lines": [start, end] }`. A line range is optional, except when explaining an ambiguity.

   A page under `content/_repository/` states facts about a source repository. Its batch entry has `facts`:
   - Read only the facts shown. When such a page comes back, only its new facts are shown.
   - Support a proposal with `{ "path": "content/_repository/…", "fact": "F12" }` for each fact it rests on. A line range becomes the whole facts it touches.
   - A fact says what the source contains or declares. So a definition says what the term means in this system, and never what others should do or use. Add no strength, rating or recommendation.
   - `confirmed: false` means that nobody who knows the system has confirmed the fact. Tell the team when a proposal rests only on such facts.
   - A gap is never evidence, and neither is a superseded fact. Never take a gap to mean that the system lacks something.

   When the source repository has its own ontology, `content/_repository/manifest.json` lists the terms it defines under `ontology.terms`. If one of them is the concept you need, reuse it: propose `{ "canonicalName": "Order", "reuses": true, "synonyms": […], "supportingPages": […] }`, with no `definition`. The source keeps the only definition, so never reword it or write your own. To show the team what the term means, point to the file in the source that `ontology.path` names. The helper refuses a new term with a name that the source defines, and a reused term cannot be merged, split or renamed.

   Never cite a line that holds [unconverted: …] text. That content was not converted, so it is not evidence. When a page in the batch has `partialSource: true`, tell the team which gaps it has, as listed in its `gaps`.

3. Write the proposals to a JSON file as an array, then offer them. The valid ones are saved even when others are rejected, and a name that is already offered or accepted is rejected. So after exit code 1, fix and resubmit only the rejected proposals.

   ```
   node scripts/import-vocabulary.mjs offer --file proposals.json
   ```

4. Show each offered proposal to the team: its definition, synonyms, supporting pages and any partial-source gaps. Apply only the steering the team asks for. Write one operation to a JSON file and run `steer` for each:

   ```
   node scripts/import-vocabulary.mjs steer --file op.json
   ```

   The operations are:
   - `{"op":"merge","ids":[…],"into":{"canonicalName","definition"}}`;
   - `{"op":"split","id","into":[{"canonicalName","definition","supportingPages":[paths]}]}`;
   - `{"op":"rename","id","canonicalName"}`;
   - `{"op":"drop","id","reason"}`;
   - `{"op":"set-pages","id","supportingPages":[…]}`;
   - `{"op":"accept","id","rationale"}`.

   Only accept when the team says so, with their rationale. `split` divides evidence by page, so when the parts rest on different facts of one page, run `set-pages` on each part.

5. When pages give a term different meanings, or it is unclear whether two terms mean the same thing, record an ambiguity. Give at least two interpretations, each citing passages with line ranges. A proposal it affects cannot be accepted until the team decides or defers it.

   ```
   node scripts/import-vocabulary.mjs ambiguity --file ambiguity.json
   node scripts/import-vocabulary.mjs close-ambiguity --id a-3 --kind decided --text "…"
   ```

6. When the team wants to follow something up, record a question. Include:
   - the `question`;
   - the `prompt` that raised it;
   - the `evidence` passages;
   - `why` the answer is needed;
   - the proposals it `affects`;
   - optionally, an `expertRequest` link.

   ```
   node scripts/import-vocabulary.mjs question --file question.json
   node scripts/import-vocabulary.mjs close-question --id q-4 --kind resolved --text "…"
   ```

7. Mark the batch's pages done:

   ```
   node scripts/import-vocabulary.mjs done --pages content/S/1-a.md,content/S/2-b.md
   ```

   For a page of facts, this marks its current facts as done.

## 5. Publish the vocabulary

When Graph is offered for this group, `publish` refuses until the owner team's Graph decision is recorded. Ask the team whether Graph is planned or skipped for the group, then run the command with their answer. Never choose for them.

```
node scripts/import-vocabulary.mjs graph-plan --value planned|skipped
```

If the helper says Graph is deferred, no decision is needed. If the team skips Graph, run this once the Vocabulary pull request has merged, to close the Graph sub-issue as not planned:

```
node scripts/import-graph.mjs close-skipped
```

When the owner team says the accepted terms are ready, run:

```
node scripts/import-vocabulary.mjs publish
```

Publishing does the following:
1. Writes the accepted terms to `docs/ontology.ttl`. A reused term is written as a reference to the source's term and declares nothing.
2. Regenerates `docs/ontology.md` with the ontology kit, and runs the kit's term check.
3. Only when everything passes, records a decision for each term in `import/decisions/vocabulary.json`, commits on `import/vocabulary` and opens the Vocabulary pull request.

When the group already has a published graph, `publish` also renders the ontology kit's view of it again, in a second commit. If it says that the view could not be rendered, show the team the reason: the pull request is open, but the kit's check fails until the graph is put right. Never edit graph files yourself.

If validation fails, nothing is opened, and the draft stays in the working tree. Show the team the failing checks and the affected terms, and decide with them how to resolve each one before publishing again. When accepting a term, pass `"discussion"` in the accept operation, linking the pull request comment the team used as part of the decision.

## A page found later

When the owner team adds a page that turned up after the vocabulary was published, the export is run again first. Then work as in sections 1 to 5: `next-batch` offers only the pages not yet done, so only the new page is reviewed. Do not reopen accepted terms, decisions or closed questions unless the team asks. `publish` writes all accepted terms again, earlier ones included.
- On GitHub, `publish` refuses while the earlier Vocabulary pull request is still open. Ask the team to finish that review first.
- In local mode, the earlier round's progress is on `import/vocabulary`. Run the export and this round on that branch. If `publish` says `import/vocabulary` holds an earlier round this branch does not contain, tell the team, and check out that branch. Never delete it yourself.

## Local mode

When `confluence-import.json` has `"localMode": true`, the helper runs without GitHub, and the commands stay the same:
- `preflight` checks that the export commit of each source (the last commit to change `content/manifest.json` or `content/_repository/manifest.json`) is in the current branch, not that an Export sub-issue is closed.
- `namespace-check` reads each entry in `divisions` as a local checkout's path, from `<path>/dist/catalog.json`.
- `publish` commits on `import/vocabulary` and stops. It pushes nothing and opens no pull request. Tell the team which branch holds the commit and where the drafted pull request body is.

Never switch local mode on yourself. The owner team chooses it in `confluence-import.json`.
