// The standard approval-scope wording that phase pull requests state and the reader handoff checks (B74, U44).

/** The heading every phase template uses for the approval scope. */
export const APPROVAL_SCOPE_HEADING = "## Approval scope";
/** The standard wording of what an Export approval covers (B74, U44). */
export const EXPORT_APPROVAL_SCOPE = "Approval of this pull request covers selection accounting and sampled fidelity of the exported pages to the recorded source versions, with known gaps disclosed in content/manifest.json. It does not establish the source content's factual accuracy, authority or current applicability, which need their own evidence.";
/** The standard wording of what a repository Export approval covers (B21). */
export const REPOSITORY_EXPORT_APPROVAL_SCOPE = "Approval of this pull request covers the accounting of the selected paths and a sampled check of facts against the source at the pinned commit, with gaps, disagreements and unexamined areas disclosed in content/_repository/. It does not establish that the source is right, that what it contains is in use, or that anyone else should use it.";
/** The standard wording of what a division Export approval covers: publishing to the group's readers (B8, B16). */
export const DIVISION_EXPORT_APPROVAL_SCOPE = "Approval of this pull request covers publishing these facts and gaps to everyone who can read this group repository. It does not judge the source's architecture, and it does not show that anything named is in use or that anyone should use it. Read the Warnings section first. A wrong fact can be corrected with node scripts/division-export.mjs correct; tell the source's owners too, because the assertion is fixed in their knowledge graph.";
/** The standard wording of what a Vocabulary approval covers. */
export const VOCABULARY_APPROVAL_SCOPE = "Approval of this pull request accepts each listed term and definition as supported by the cited exported pages at the named Export revision, with the limitations and ambiguity resolutions recorded in import/decisions/vocabulary.json. It does not establish the source content's authority or current applicability.";
/** Added after the Vocabulary approval scope when a term rests on a fact. */
export const VOCABULARY_FACTS_NOTE = "Where a term rests on a fact from the source repository, the fact is evidence of what that repository contains, not of what anyone should use.";
/** Added after the Graph approval scope when an accepted claim rests on a fact. */
export const GRAPH_FACTS_NOTE = "Where a claim rests on a fact from the source repository, it says what that repository contains or declares, not what anyone should use.";
/** The standard wording of what a Join approval covers, as the Join template states it. */
export const JOIN_APPROVAL_SCOPE = "Approval of this pull request publishes `.division-ontology.json`, so each target division can read this repository's Turtle ontology in the group's namespace once a repository administrator has completed the route for that division.";
/** The approval scope stated in every Graph pull request. */
export const GRAPH_APPROVAL_SCOPE = "Approval of this pull request accepts each listed claim as supported by its cited exported lines at the named Export revision, with the confidence and limitations recorded in import/decisions/graph.json. Held claims, including claims held because their conditions cannot be represented in the source graph, are not part of the graph.";
