import { createHash } from "node:crypto";
import { posix } from "node:path";
import { scanText } from "../lib/content-scanner.mjs";
import { WITHHELD_NOTICE } from "../lib/extract-page.mjs";
import { DEFAULT_ONTOLOGY_PATH } from "../lib/repository-manifest.mjs";
import { visible } from "../lib/safe-text.mjs";
import { expandTerm, parsePrefixes } from "../lib/turtle-prefixes.mjs";
import { decodeSource } from "./source-text.mjs";

const OWL_CLASS = "http://www.w3.org/2002/07/owl#Class";

/**
 * Where the source keeps an InternalOntology's Turtle, or null (B42): the ontologyPath of a root ontology.config.json with .ttl in place of .md, else docs/ontology.ttl. Only a path that is in the tree is returned.
 * @param {{paths: string[], config: string|null}} input Every path at the commit, and the text of ontology.config.json when there is one.
 * @returns {string|null} The path.
 */
export function ontologyPathIn({ paths, config }) {
  const places = [DEFAULT_ONTOLOGY_PATH];
  try {
    const { ontologyPath } = JSON.parse(config);
    places.unshift(posix.normalize(ontologyPath).replace(/\.md$/, ".ttl"));
  } catch {
    // No config, or one that names no path: the kit's default place is left.
  }
  return places.find((place) => paths.includes(place)) ?? null;
}

/**
 * Reads the terms an InternalOntology defines: each subject in its default namespace declared as a class. A term's description is its rdfs:comment or, for a kind of term the kit gives none, such as a subsystem, its kit:whatItIs.
 * @param {{text: string, parseTurtle: Function}} input The Turtle and the kit's parser.
 * @returns {{namespace: string, terms: {name: string, description: string}[]}} The namespace and the terms, sorted by name.
 * @throws {Error} When the text does not parse, or has no default prefix. The message holds no text from the source.
 */
export function readOntologyTerms({ text, parseTurtle }) {
  const prefixes = parsePrefixes(text);
  const namespace = prefixes.get("");
  if (!namespace) throw new Error("it declares no default prefix");
  let triples;
  try {
    triples = parseTurtle(text);
  } catch (error) {
    throw new Error(whereIn(text, error));
  }
  const subjects = Map.groupBy(triples, ({ subject }) => expandTerm(subject, prefixes));
  const terms = [];
  for (const [address, about] of subjects) {
    if (!address?.startsWith(namespace) || address === namespace) continue;
    if (!about.some(({ predicate, object }) => predicate === "a" && expandTerm(object, prefixes) === OWL_CLASS)) continue;
    const value = (name) => about.find(({ predicate }) => predicate === name)?.object;
    terms.push({ name: address.slice(namespace.length), description: value("rdfs:comment") ?? value("kit:whatItIs") ?? "" });
  }
  return { namespace, terms: terms.sort((a, b) => (a.name < b.name ? -1 : 1)) };
}

// The kit's message quotes the line, which is source text. Say where it is instead.
function whereIn(text, error) {
  const quoted = /: "(.*)"$/s.exec(error.message)?.[1];
  const found = text.split("\n").flatMap((line, index) => (quoted && line.trim() === quoted ? [index + 1] : []));
  return (found.length === 1 ? `line ${found[0]}` : "it") + " is not Turtle as the kit writes it";
}

const even = (description) => description.trim().replace(/\s+/gu, " ");

/**
 * The hash that tells whether a definition changed (ADR 0015): the SHA-256 of the description with white space evened out.
 * @param {string} description The description.
 * @returns {string} 64 hex characters.
 */
export function definitionHash(description) {
  return createHash("sha256").update(even(description)).digest("hex");
}

/**
 * The descriptions in one version of the source's ontology, as a returned term can show them (B65, ADR 0015): each on one line, and replaced by WITHHELD_NOTICE when it is suspected of holding a secret.
 * @param {{reader: import("./source-reader.mjs").SourceReader, contentId: string, encoding: string|null, parseTurtle: Function}} input The reader, the file's blob and encoding, and the kit's parser.
 * @returns {Promise<Map<string, string>>} Term name to description.
 * @throws {Error} When the file cannot be read or parsed. The message holds no text from the source.
 */
export async function readDescriptions({ reader, contentId, encoding, parseTurtle }) {
  const { text } = decodeSource((await reader.blobs([contentId])).get(contentId), encoding);
  if (text === undefined) throw new Error("it can no longer be decoded");
  const safe = (description) => (scanText(description).length || scanText(even(description)).length ? WITHHELD_NOTICE : visible(even(description)));
  return new Map(readOntologyTerms({ text, parseTurtle }).terms.map(({ name, description }) => [name, safe(description)]));
}
