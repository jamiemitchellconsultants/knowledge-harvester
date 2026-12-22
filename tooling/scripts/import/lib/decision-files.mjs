// Where the published ReviewDecision records live. In lib/ because the reader handoff, installed in every
// scope, reads them, while the code that writes them is installed only with its phase.

/** The published ReviewDecision files. */
export const DECISIONS_FILES = { Vocabulary: "import/decisions/vocabulary.json", Graph: "import/decisions/graph.json" };
