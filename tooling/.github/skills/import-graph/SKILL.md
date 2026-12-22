---
name: import-graph
description: Use when the owner team extracts a knowledge graph from the approved export in content/, which holds exported Confluence pages, facts from a source repository, or both, proposing claims between the group's vocabulary terms with relationships from the primary division's master list, citing exact exported lines and facts, and recording conflicts, relationship proposals and the team's decisions.
---

# Import graph

You read the exported pages, and the facts that a repository export published, and draft claims. The helper `scripts/import-graph.mjs` enforces every rule, and the owner team decides. Run each command from the repository root. Each prints JSON. Exit code 1 means the helper refused the input; read its message, fix the input and try again. Exit code 2 means stop and tell the team.

Never edit `import/graph-progress.json` by hand. Every change goes through the helper, which saves it after each command.

## 1. Check that extraction may start

```
node scripts/import-graph.mjs preflight
```

If `ready` is false, show the team each `missing` item and stop. Do not open any file in `content/` until preflight passes.

If preflight prints a `note`, show it to the team. In a group with division evidence, `content/_repository/` is never evidence for a term or a claim, and the gate fails any that cites it. When the division evidence is the group's only export, there is nothing to work from until a Confluence export is added.

## 2. Pick up where the last session left off

```
node scripts/import-graph.mjs resume
```

Show the `markdown` to the team. When claims are returned for review, decide those first, as section 3 describes. Then go through the open questions and open conflicts, and the claims awaiting review.

## 3. Claims returned for review

A later export of the source repository can return a claim that the team accepted, because a fact it rests on was superseded. The published claim stands until the team decides. `next-batch` refuses while claims wait. Add `--skip-returned` only when the team says it wants to put them off.

1. List them:

   ```
   node scripts/import-graph.mjs returned
   ```

2. Show the team each one: the claim, its `decision`, and for each cause the `reason`, the old `fact` and any `replacementFacts`.

3. Ask for the team's decision on each, then run `steer` with one of:
   - `{"op":"confirm","id","rationale","confidence","confidenceReason","evidenceBasis"}`: the claim stands on its current evidence. The replacements take the place of the superseded facts, so `evidenceBasis` names those. Add `"citations"` when it should rest on other facts or pages.
   - `{"op":"amend","id",…,"subject","relationship","object"}`: as confirm, with another subject, relationship or object.
   - `{"op":"drop-returned","id","reason"}`: the claim goes from the graph.

A claim with no current evidence cannot be confirmed as it is. Give it other facts with `citations`, or drop it.

To take back an accepted claim that is not waiting, use `{"op":"drop","id","reason"}`. The team needs this when `import-vocabulary` says that a claim uses a term which has to go. Publish the graph and let it merge before the vocabulary that gives up the term.

When `git pull` stops because `import/graph-progress.json` has unpublished work, keep the version in this checkout. The next command finds what the export returned.

## 4. Work through the pages in batches

Repeat until `next-batch` returns an empty list:

1. Take the next batch:

   ```
   node scripts/import-graph.mjs next-batch --size 10
   ```

2. Read each page in the batch. Draft claims only from what the pages say, and only between terms the group's vocabulary already declares, or reuses from the source repository's own ontology. Use a relationship from the primary division's master list. Each claim needs:
   - `subject` and `object`, each a vocabulary term name. Give a reused term its plain name, without the `reused-` prefix;
   - `relationship`, a master-list relationship name;
   - `citations`, each `{ "path": "content/…", "startLine": n, "endLine": m }` giving the exact exported lines;
   - `conditions` when the evidence says the claim holds only in some context, each `{ "text", "citations" }`.

   A page under `content/_repository/` states facts about a source repository. Its batch entry has `facts`:
   - Read only the facts shown. When such a page comes back, only its new facts are shown.
   - Cite `{ "path": "content/_repository/…", "fact": "F12" }` for each fact that the claim rests on. A line range becomes the whole facts it touches.
   - Draw a claim only when a fact says what the source contains or declares about both terms. Never claim what others should use, and add no strength, rating or recommendation.
   - `confirmed: false` means that nobody who knows the system has confirmed the fact. Tell the team when a claim rests only on such facts.
   - A gap is never evidence, and neither is a superseded fact. Never take a gap to mean that the system lacks something.

   Never cite a line that holds [unconverted: …] text. That content was not converted, so it is not evidence. When a page has `partialSource: true`, tell the team which gaps it has.

3. Write the claims to a JSON file as an array, then offer them. A claim whose relationship is not on the master list is held, not offered.

   ```
   node scripts/import-graph.mjs offer --file claims.json
   ```

4. Show each offered claim to the team with its citations, conditions and any partial-source gaps. For a claim that rests on facts, show the `sources` that `offer` and `resume` give, each a `path@commit` with its lines. Apply only the steering the team asks for. Write one operation to a JSON file and run `steer` for each:

   ```
   node scripts/import-graph.mjs steer --file op.json
   ```

   The operations are:
   - `{"op":"accept","id","rationale","confidence","confidenceReason","evidenceBasis":[{"path","startLine","endLine","basis"}]}`, where `confidence` is `high`, `medium` or `low`, and `evidenceBasis` has one entry per citation with `basis` set to `firsthand`, `documentation` or `inference`. For a fact, an entry can be `{ "path", "fact", "basis" }`. Add `"expertInput"` with a link when the team consulted an expert;
   - `{"op":"drop","id","reason"}`;
   - `{"op":"set-citations","id","citations":[…]}`;
   - `{"op":"set-conditions","id","conditions":[…]}`.

   Only accept when the team says so, with their rationale, confidence and the basis of each piece of evidence.

5. When claims disagree, or hold only in different contexts, give each its conditions with citations, then record the conflict. A claim it affects cannot be accepted until the team decides or defers it.

   ```
   node scripts/import-graph.mjs conflict --file conflict.json
   node scripts/import-graph.mjs close-conflict --id a-3 --kind decided --text "…" --keep c-1,c-2
   ```

6. When a claim holds only under conditions, keep the conditions. Tell the owner team that accepting it records their decision, but holds the claim with the reason "conditions cannot be represented in the source graph". Never restate the claim without its conditions to get it published.

7. When a claim needs a relationship the master list does not have, draft a proposal to the primary division. Tell the team to submit the drafted file by fork and pull request, then record what happens to it:

   ```
   node scripts/import-graph.mjs propose-relationship --relationship feeds --definition "…" --claims c-4
   node scripts/import-graph.mjs proposal-status --id r-5 --status submitted --reference https://github.com/…/pull/…
   ```

   When the proposal merges, its claims return to review and are checked against the master list again.

8. When the team wants to follow something up, record a question, as for the vocabulary:

   ```
   node scripts/import-graph.mjs question --file question.json
   node scripts/import-graph.mjs close-question --id q-4 --kind resolved --text "…"
   ```

9. Mark the batch's pages done:

   ```
   node scripts/import-graph.mjs done --pages content/S/1-a.md,content/S/2-b.md
   ```

   For a page of facts, this marks its current facts as done.

## 5. Publish the graph

When the owner team says the accepted claims are ready, run:

```
node scripts/import-graph.mjs publish
```

Publishing writes the accepted claims to the source graph, records the decisions and the held claims, and opens the Graph pull request. It:
- writes `.division-relationships.json`, a covered `content/**` coverage and a refresh record for every exported file, alongside the claims;
- runs the kit's source graph check before anything is committed, then commits the source and the generated view as two commits;
- reports the held claims, including any held because their conditions cannot be represented in the source graph.

A later round, such as one that decides returned claims, publishes the same way. It is refused while the Graph pull request of an earlier round is open. The pull request lists the claims that went and those that still wait. When the helper says that the approved export is newer than the checkout, pull the default branch and decide what it returns first.

If a check fails, nothing is committed or opened. Show the team the failing check and decide with them how to resolve it.

After the Graph pull request merges, changing any file under `content/` needs a new refresh record in the same pull request. The kit's `source-graph-check` workflow enforces this.
