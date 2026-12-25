// The ImportGate's Vocabulary checks (C9, B66, B77): every term the group declares is in its namespace, the
// kit config agrees with the group config, and the Turtle source is present. Division availability is
// advisory (B65) and is not consulted here. Where the group's source repository has its own ontology, its terms stay
// defined there and nowhere else (B43, B44).

import { REUSED_PREFIX, declaredTerms, readReusedTerms, reusedTermNote } from "../lib/reused-terms.mjs";
import { EXTRACT_FOLDER } from "../lib/repository-manifest.mjs";
import { displayField } from "../lib/safe-text.mjs";
import { expandTerm, parsePrefixes } from "../lib/turtle-prefixes.mjs";

export { parsePrefixes };

/** The name of an IRI: the part after the namespace, or after its last "#" or "/". */
function nameOf(iri, namespace) {
  if (iri.startsWith(namespace)) return iri.slice(namespace.length);
  return iri.slice(Math.max(iri.lastIndexOf("#"), iri.lastIndexOf("/")) + 1);
}

const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

/** Whether a predicate gives its subject a type, as any reader of Turtle takes it: "a", rdf:type under whatever prefix the file gives that namespace, or the full address. The kit's parser returns the predicate as written. */
const givesType = (predicate, prefixes) => predicate === "a" || predicate === "rdf:type" || expandTerm(predicate, prefixes) === RDF_TYPE;

/**
 * Whether the Turtle holds a statement in a block that starts with a prefix line. The kit's parser skips the whole of such a block, but another reader of Turtle would not, so nothing that reads through the kit sees the statement.
 * @param {string} ttlText The Turtle.
 * @returns {boolean} True when a block that starts with a prefix line holds a line that is not one.
 */
export function hidesStatements(ttlText) {
  return ttlText.split(/\n\s*\n/).some((block) => /^\s*@prefix/.test(block) && block.split("\n").some((line) => line.trim() && !/^\s*@prefix\s/.test(line)));
}

/** The problem for a file that hidesStatements. */
const hiddenProblem = (ttlPath) => `${ttlPath} holds a statement right after a prefix line, where the ontology kit does not read it.`;

/**
 * Checks that every term the group declares (a subject with a type, other than ":") is in the group namespace, and that the kit config agrees (B66).
 * A type is "a", rdf:type or its full address, since the division reads all three alike. A statement that the kit's parser does not read fails too, because it could declare a term that this check never sees.
 * References to other ontologies' terms (objects) are allowed.
 * @param {{ttlText: string, namespace: string, kitNamespace: string, parseTurtle: (text: string) => {subject: string, predicate: string, object: string}[], ttlPath?: string}} input Turtle, group namespace, ontology.config.json namespaceUri, the kit parser and the Turtle path for messages (default docs/ontology.ttl).
 * @returns {string[]} Problems.
 */
export function checkDeclaredNamespace({ ttlText, namespace, kitNamespace, parseTurtle, ttlPath = "docs/ontology.ttl" }) {
  const problems = [];
  if (kitNamespace !== namespace) {
    problems.push(`ontology.config.json namespaceUri (${kitNamespace}) differs from confluence-import.json namespace (${namespace}).`);
  }
  const prefixes = parsePrefixes(ttlText);
  const seen = new Set();
  for (const triple of parseTurtle(ttlText)) {
    if (!givesType(triple.predicate, prefixes) || triple.subject === ":" || seen.has(triple.subject)) continue;
    seen.add(triple.subject);
    const iri = expandTerm(triple.subject, prefixes);
    if (iri === null) {
      problems.push(`Term ${triple.subject} uses a prefix that ${ttlPath} does not declare.`);
      continue;
    }
    if (!iri.startsWith(namespace)) {
      problems.push(`Term ${nameOf(iri, namespace)} is declared as ${iri}, outside the group namespace ${namespace}.`);
    }
  }
  if (hidesStatements(ttlText)) problems.push(hiddenProblem(ttlPath));
  return problems;
}

/** What a reference holds (ADR 0013). */
const REFERENCE_PREDICATES = ["owl:sameAs", "kit:invariant", "a", "rdfs:label"];

/**
 * The triples with every subject in the group's namespace written as ":Name", whatever prefix or full address the file uses, and every other one that can be expanded as "<address>".
 * @param {{ttlText: string, triples: {subject: string, predicate: string, object: string}[], namespace: string}} input The Turtle, its triples from the kit's parser, and the group's namespace.
 * @returns {{subject: string, predicate: string, object: string}[]} The triples, with a type always given as "a".
 */
export function localTriples({ ttlText, triples, namespace }) {
  const prefixes = parsePrefixes(ttlText);
  return triples.map((triple) => {
    const address = expandTerm(triple.subject, prefixes);
    const subject = address === null ? triple.subject : address.startsWith(namespace) ? `:${address.slice(namespace.length)}` : `<${address}>`;
    return { ...triple, subject, predicate: givesType(triple.predicate, prefixes) ? "a" : triple.predicate };
  });
}

/**
 * The terms of a vocabulary, as carrySourceTerms compares them with the source's (B65).
 * @param {{ttlText: string|null, parseTurtle: Function, namespace: string}} input The Turtle, or null when there is none, the kit's parser and the group's namespace.
 * @returns {{declared: string[], reused: {name: string}[]}} The names that the group declares, and the references it holds.
 */
export function vocabularyNames({ ttlText, parseTurtle, namespace }) {
  if (!ttlText || !namespace) return { declared: [], reused: [] };
  const triples = localTriples({ ttlText, triples: parseTurtle(ttlText), namespace });
  return { declared: declaredTerms(triples), reused: readReusedTerms(triples) };
}

/** The names of the source's that the group's own subjects take, as a name or, for a class, as its label. */
function takenNames(bySubject, isSourceName) {
  const taken = [...bySubject].flatMap(([subject, about]) => {
    if (!subject.startsWith(":") || subject.startsWith(`:${REUSED_PREFIX}`)) return [];
    const types = about.filter(({ predicate }) => predicate === "a").map(({ object }) => object);
    const isTerm = !types.length || types.includes("owl:Class");
    return [subject.slice(1), ...(isTerm ? about.filter(({ predicate }) => predicate === "rdfs:label").map(({ object }) => object) : [])];
  });
  return [...new Set(taken)].filter(isSourceName).sort();
}

/** What is wrong with what one reference stands for, or null. */
function linkProblem({ name, sourceTerm }, ontology) {
  const reference = `${REUSED_PREFIX}${displayField(name)}`;
  if (!sourceTerm) return `${reference} stands for nothing: it has no owl:sameAs link.`;
  if (!ontology) return `${reference} stands for a term of the source, but the approved export has no source ontology.`;
  const term = ontology.terms.find((each) => ontology.namespace + each.name === sourceTerm);
  if (!term) return `${reference} stands for ${displayField(sourceTerm)}, which the source does not define.`;
  return term.name === name ? null : `${reference} stands for ${displayField(sourceTerm)}, whose name is ${displayField(term.name)}.`;
}

/**
 * Checks that the group keeps a namespace of its own, apart from the source's (B44). The gate runs it on every pull request, so that no pull request of any kind can move the group's terms into the source's namespace.
 * @param {{namespaces: (string|null|undefined)[], ontologies: ({namespace: string}|null|undefined)[]}} input The group's namespaces to check, such as the one in confluence-import.json and the namespaceUri in ontology.config.json, and the source ontologies to check them against, such as the approved manifest's and the head's. Empty or missing entries are skipped.
 * @returns {string[]} One problem for each distinct namespace that is a source's own; none when there is no source ontology.
 */
export function checkGroupNamespace({ namespaces, ontologies }) {
  const sources = new Set(ontologies.filter(Boolean).map(({ namespace }) => namespace));
  return [...new Set(namespaces.filter(Boolean))].filter((namespace) => sources.has(namespace))
    .map((namespace) => `The group's namespace ${displayField(namespace)} is the source's own namespace, so new terms would go there. Give the group a namespace of its own.`);
}

/**
 * The checks on the source's own terms (B43, B44, ADR 0013, ADR 0015):
 * - the group's namespace is the source's;
 * - a declared term has the name of a term the source defines, or the vocabulary states something about the source's term itself;
 * - a reference stands for an address that is not one of the source's terms, or its name is not that term's;
 * - a reference has a type or a label, which would declare it, or holds anything but its link and its fixed note, which could define or rate it.
 * @param {{triples: {subject: string, predicate: string, object: string}[], namespace: string, ontology: {namespace: string, terms: {name: string}[]}|null}} input The head's vocabulary, from localTriples when it may have been written by hand, the group's namespace and the approved manifest's ontology.
 * @returns {string[]} Problems, in that order. With no ontology, any reference is a problem.
 */
export function checkSourceTerms({ triples, namespace, ontology }) {
  const bySubject = Map.groupBy(triples, ({ subject }) => subject);
  const problems = [];
  if (ontology) {
    problems.push(...checkGroupNamespace({ namespaces: [namespace], ontologies: [ontology] }));
    const names = new Set(ontology.terms.map(({ name }) => name));
    problems.push(...takenNames(bySubject, (name) => names.has(name)).map((name) => `${displayField(name)} is declared by the group, but the source's own ontology defines it. Reuse the source's term instead.`));
    const about = [...bySubject.keys()].filter((subject) => subject.startsWith(`<${ontology.namespace}`)).sort();
    problems.push(...about.map((subject) => `The vocabulary states something about the source's own term ${displayField(subject.slice(1, -1))}. Only the source may do that.`));
  }
  const references = readReusedTerms(triples);
  const wrong = new Map(references.map((reference) => [reference.name, linkProblem(reference, ontology)]).filter(([, problem]) => problem));
  problems.push(...wrong.values());
  for (const name of new Set(references.map((reference) => reference.name))) {
    const about = bySubject.get(`:${REUSED_PREFIX}${name}`), reference = `${REUSED_PREFIX}${displayField(name)}`;
    if (about.some(({ predicate }) => predicate === "a" || predicate === "rdfs:label")) problems.push(`${reference} must not have a type or a label, because that would declare it as a term of the group.`);
    else if (!wrong.has(name) && !isPlainReference(about, name)) problems.push(`${reference} must hold only its link and its fixed note, because the source keeps the term's only definition.`);
  }
  return problems;
}

/** Whether a reference holds exactly what reusedTermBlock writes. */
function isPlainReference(about, name) {
  const [link, note, ...more] = about;
  return !more.length && link.predicate === "owl:sameAs" && note?.predicate === "kit:invariant" && note.object === reusedTermNote(name, link.object.slice(1, -1));
}

/**
 * Checks that a vocabulary states only what the ontology kit writes (Q7), so that there is nowhere to put a strength, a second definition, or a link that makes a group's term stand for the source's. References are left to checkSourceTerms, apart from what their blocks hide.
 * @param {{ttlText: string, kit: {parseTurtle: Function, triplesToModel: Function, modelToTriples: Function}, ttlPath?: string}} input The Turtle, the group's kit and the Turtle path for messages (default docs/ontology.ttl).
 * @returns {string[]} One problem for each subject and predicate that the kit does not write, and one when the file holds statements that the kit does not read.
 */
export function checkKitStatements({ ttlText, kit, ttlPath = "docs/ontology.ttl" }) {
  const triples = kit.parseTurtle(ttlText);
  const key = ({ subject, predicate, object }) => JSON.stringify([subject, predicate, object.trim()]);
  const written = new Set(kit.modelToTriples(kit.triplesToModel(triples)).map(key));
  const isLink = ({ subject, predicate }) => subject.startsWith(`:${REUSED_PREFIX}`) && REFERENCE_PREDICATES.includes(predicate);
  const unknown = new Set(triples.filter((triple) => !isLink(triple) && !written.has(key(triple))).map(({ subject, predicate }) => `${displayField(predicate)} about ${displayField(subject)}`));
  const problems = [...unknown].map((what) => `${ttlPath} states ${what}, which the ontology kit does not write. A vocabulary has no place for it.`);
  if (hidesStatements(ttlText)) problems.push(hiddenProblem(ttlPath));
  return problems;
}

/**
 * Checks that each decision that cites an ExtractPage names a fact on it (B8). What the fact says, and whether it supports the term, is for the reviewers.
 * A term that waits for review may rest on a fact that was published once and has gone since: it stays as it was approved until the team decides it (B36).
 * @param {{record: {decisions?: import("../extract/decisions.mjs").VocabularyDecision[]}, extract: import("../lib/extract-store.mjs").ExtractData|null, waiting?: import("../lib/evidence-carrier.mjs").ReturnedItem[]}} input The head's decisions, the extract at their Export revision, and the terms that wait in the head's record (default none).
 * @returns {string[]} Problems, each naming the term.
 */
export function checkFactEvidence({ record, extract, waiting = [] }) {
  const gone = ({ term, fact }) => extract && !extract.facts.has(fact) && fact.slice(1) < extract.manifest.nextFact
    && waiting.some(({ name, causes }) => name === term && causes.some((cause) => cause.fact === fact));
  return factDecisions(record).flatMap(({ term, evidence }) => evidence.flatMap(({ path, fact }) => {
    if (!fact) return [`${displayField(term)} cites ${displayField(path)} without naming a fact.`];
    return extract?.pageOf.get(fact) === path || gone({ term, fact }) ? [] : [`${displayField(term)} rests on ${displayField(fact)}, which is not on ${displayField(path)} at its Export revision.`];
  }));
}

/**
 * The decisions that cite an ExtractPage, with those citations.
 * @param {{decisions?: import("../extract/decisions.mjs").VocabularyDecision[]}|null} record The decisions file.
 * @returns {{term: string, evidence: {path: string, fact?: string}[]}[]} One entry for each such decision.
 */
export function factDecisions(record) {
  const inExtract = ({ path, fact }) => fact !== undefined || String(path).startsWith(`${EXTRACT_FOLDER}/`);
  return (record?.decisions ?? []).map(({ term, evidenceBasis }) => ({ term: String(term), evidence: (evidenceBasis ?? []).filter(inExtract).map(({ path, fact }) => ({ path: String(path), ...(fact ? { fact: String(fact) } : {}) })) }))
    .filter(({ evidence }) => evidence.length);
}

/**
 * The Vocabulary phase checks (B77, B66). A deferred Graph needs no GraphPlan; checkGraphDecision holds the rule for a delivered one. Division availability is not consulted.
 * @param {{config: import("../lib/group-config.mjs").GroupConfig, ttlText: string|null, kitConfig: {namespaceUri: string}|null, parseTurtle: Function, tooling: import("../lib/tooling-manifest.mjs").ToolingManifest, ttlPath?: string}} input Head config, Turtle and kit config, the kit parser, the base tooling manifest and the Turtle path for messages (default docs/ontology.ttl).
 * @returns {{problems: string[], notes: string[]}} The result.
 */
export function checkVocabulary({ config, ttlText, kitConfig, parseTurtle, ttlPath = "docs/ontology.ttl" }) {
  if (!config.namespace) return { problems: ["namespace is empty in confluence-import.json."], notes: [] };
  if (ttlText === null) return { problems: [`${ttlPath} is missing at the head commit.`], notes: [] };
  if (!kitConfig) return { problems: ["ontology.config.json is missing or invalid at the head commit."], notes: [] };
  return { problems: checkDeclaredNamespace({ ttlText, namespace: config.namespace, kitNamespace: kitConfig.namespaceUri, parseTurtle, ttlPath }), notes: [] };
}
