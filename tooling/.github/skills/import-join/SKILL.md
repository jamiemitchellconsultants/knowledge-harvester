---
name: import-join
description: Use when the owner team joins the group repository to its target divisions after the vocabulary (and any graph) is published, writing the membership file, opening the Join pull request, giving a repository administrator the actions for each division, and checking each division's import status.
---

# Import join

The helper `scripts/import-join.mjs` enforces every rule. Run each command from the repository root. Exit code 2 means the step is not done: show the team the report and stop.

## 1. Write the membership file

```
node scripts/import-join.mjs prepare
```

This runs the final namespace check against every target division's published catalog, then writes `.division-ontology.json`.
- On a clash nothing is written. Show the team each clash; they agree a different namespace or resolve it with the division stewards.
- When the vocabulary only reuses terms that the source repository defines, nothing is written, because a division would find nothing declared here. Show the team the report: they can join the source repository itself instead.
- When a catalog cannot be read, the file is still written but the check is pending. Re-run the check when the catalog can be read:

  ```
  node scripts/import-join.mjs check
  ```

## 2. Open the Join pull request

Commit `.division-ontology.json` on a branch and open the Join pull request with `.github/PULL_REQUEST_TEMPLATE/join.md`. Fill in the Join sub-issue number. The template refers to the sub-issue without closing it: merging the pull request leaves the sub-issue open, and `status` closes it in step 4 once every division is current.

## 3. Give a repository administrator the actions

```
node scripts/import-join.mjs actions
```

Show the printed actions to a repository administrator. A division in this repository's organisation needs an App grant. Any other division uses its steward-registered route, and when the group published a graph, the action carries the `relationshipNames` item for the stewards to add.

## 4. Check each division's import status

After the Join pull request merges and the divisions have synced, run:

```
node scripts/import-join.mjs status
```

It reads each division's catalog once. When every division shows this repository as `current`, it closes the Join sub-issue. Otherwise it lists the divisions that do not.

## 5. Re-run status later

Never wait or poll for a division's sync. Tell the team which divisions are not yet current and re-run `status` in a later session, after the division's next sync.
