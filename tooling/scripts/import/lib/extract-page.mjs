// The ExtractPage format (C20, ADR 0011). One closed format, written and read here only, so that there is nowhere
// to put a strength or a rating (B47): what is read must be exactly what would be written.
import { topicOf } from "./architecture-topics.mjs";
import { EVIDENCE_KINDS, bestKind } from "./evidence-kind.mjs";
import { renderFrontMatter } from "./front-matter.mjs";
import { lineLink } from "./source-links.mjs";

/**
 * @typedef {object} FactCitation A PathCitation as a page shows it.
 * @property {string} path The path in the source.
 * @property {string} commit The full commit.
 * @property {[number, number]} lines First and last line, from 1.
 * @property {"reviewed-architecture"|"declared-configuration"|"code"} evidenceKind The path's EvidenceKind.
 * @property {{date: string, certainty: "known"|"no-later-than"}|null} lastChanged When the path last changed, or null when unknown.
 */
/**
 * @typedef {object} FactData One ExtractedFact.
 * @property {string} id "F<n>".
 * @property {string} topic An ArchitectureTopic.
 * @property {string} statement One line of text.
 * @property {FactCitation[]} citations At least one, in path then line order.
 * @property {{names: string[], found: boolean|null}} reference The names searched for, and whether anything refers to one; found is null when names is empty.
 * @property {string|null} confirmation A link to the record of who confirmed it, or null.
 * @property {{cause: "lines-changed"|"path-left"|"corrected"|"withheld", reason: string, replacements: string[]}|null} superseded Why it was superseded, or null.
 */
/** @typedef {{topic: string, examined: string}} GapData One KnowledgeGap. */
/** @typedef {{repository: string, web: string|null, commit: string, topic: string, page: number, gap: GapData|null, facts: FactData[]}} PageData One ExtractPage. */

/** The statement every ExtractPage carries (B47, Q7). */
export const PRACTICE_STATEMENT = "This page is evidence of practice, not a recommendation. It says what the repository contained or declared at the commit above. That something is there does not show that it is in use, and nothing here says what anyone should use.";
/** What replaces a text that is suspected of holding a secret (B69). */
export const WITHHELD_NOTICE = "This text was withheld because it is suspected of holding a secret.";
/** What replaces a reason that is suspected of holding one. */
export const WITHHELD_REASON = "Withheld: a secret was suspected.";
/** The EvidenceChange values that can supersede a fact. */
export const SUPERSEDING_CAUSES = ["lines-changed", "path-left", "corrected", "withheld"];

const GAP_OPENING = "No answer was found for this topic. That is not proof that the system lacks one. Examined: ";
const UNCONFIRMED = "read from the source; not confirmed by anyone who knows the system";
const CONFIRMED = "confirmed by someone who knows the system; record: ";

/**
 * A confirmation's record link as a page can hold it. The page's format ends a link at @, a bracket, an angle bracket or a backtick, which an address may hold, as one to a chat message does, so those are written as their percent escapes, which lead to the same place.
 * @param {string} text What the team gave, without surrounding white space.
 * @returns {string|null} The link, or null when the text is not an https address or holds user information.
 */
export function pageLink(text) {
  if (typeof text !== "string" || !/^https:\/\/\S+$/i.test(text) || !URL.canParse(text)) return null;
  const address = new URL(text);
  if (address.username || address.password) return null;
  return address.href.replace(/[@()<>`]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}
const NOT_SEARCHED = "not searched";
const FOUND = "other paths in the selection refer to ";
const NOT_FOUND = "nothing in the selection was found to refer to ";

const COMMIT = "(?:[0-9a-f]{40}|[0-9a-f]{64})";
const SOURCE = new RegExp(`^- Source: \`([^\`]+)@(${COMMIT})\` lines ([1-9]\\d*)-([1-9]\\d*) \\((${EVIDENCE_KINDS.join("|")}), (?:last change unknown|last changed (no later than )?(\\d{4}-\\d\\d-\\d\\d))\\)(?: \\[open\\]\\(\\S+\\))?$`);
const SUPERSEDED = new RegExp(`^- Superseded: (${SUPERSEDING_CAUSES.join("|")})(?:, replaced by (F[1-9]\\d*(?:, F[1-9]\\d*)*))?: (.+)$`);

/** Control characters, line separators and marks that reorder the text a reader sees. A page may hold none of them. */
export const INVISIBLE = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
// In a code span a backtick would end it, and a line break or a control character would end the line or hide text.
const encoded = (text) => text.replace(new RegExp("[%`]|" + INVISIBLE.source, "gu"), (c) => [...Buffer.from(c)].map((byte) => "%" + byte.toString(16).padStart(2, "0")).join(""));
// Markdown would read a line that starts like this as a heading, a list, a fence or a hidden comment, and not as the statement.
const MARKUP = /^(?:[\\<>#+*~[_-]|```)/;
const plain = (text) => (MARKUP.test(text) ? "\\" + text : text);

const sourceLine = (citation, web) => {
  const { path, commit, lines, evidenceKind, lastChanged } = citation;
  const age = lastChanged ? `last changed ${lastChanged.certainty === "known" ? "" : "no later than "}${lastChanged.date}` : "last change unknown";
  const link = web ? ` [open](${lineLink({ web, ...citation })})` : "";
  return `- Source: \`${encoded(path)}@${commit}\` lines ${lines[0]}-${lines[1]} (${evidenceKind}, ${age})${link}`;
};

function referenceText({ names, found }) {
  if (!names.length) return NOT_SEARCHED;
  return (found ? FOUND : NOT_FOUND) + names.map((name) => `\`${encoded(name)}\``).join(", ");
}

function factBlock(fact, web) {
  const { superseded } = fact;
  const replaced = superseded?.replacements.length ? `, replaced by ${superseded.replacements.join(", ")}` : "";
  return [
    `## ${fact.id}`, "", plain(fact.statement), "",
    `- Evidence: ${bestKind(fact.citations.map(({ evidenceKind }) => evidenceKind))}`,
    ...fact.citations.map((citation) => sourceLine(citation, web)),
    `- References: ${referenceText(fact.reference)}`,
    `- Confirmation: ${fact.confirmation === null ? UNCONFIRMED : CONFIRMED + fact.confirmation}`,
    ...(superseded ? [`- Superseded: ${superseded.cause}${replaced}: ${superseded.reason}`] : []),
  ].join("\n");
}

/**
 * Renders a page.
 * @param {PageData} page The page.
 * @returns {string} Markdown ending in a newline.
 */
export function renderExtractPage(page) {
  const { repository, web, commit, topic, page: number, gap, facts } = page;
  return [
    renderFrontMatter([["repository", repository], ["web", web], ["commit", commit], ["topic", topic], ["page", number]]),
    `# ${topicOf(topic).title}, page ${number}\n`,
    `> ${PRACTICE_STATEMENT}\n`,
    ...(gap ? [`## Gap\n\n${GAP_OPENING}${gap.examined}\n`] : []),
    ...facts.map((fact) => factBlock(fact, web) + "\n"),
  ].join("\n");
}

/** Reads lines in order, and names the line that does not fit. */
function createCursor(lines) {
  let at = 0;
  const refuse = (expected, line = at) => { throw new Error(`line ${line + 1}: expected ${expected}`); };
  return {
    refuse,
    done: () => at >= lines.length - 1,
    peek: () => lines[at] ?? "",
    number: () => at + 1,
    take(pattern, expected) {
      const match = pattern.exec(lines[at] ?? "");
      if (!match) refuse(expected);
      at++;
      return match;
    },
  };
}

const isText = (value) => typeof value === "string" && value !== "";
const HEADER = {
  repository: isText,
  web: (value) => value === null || isText(value),
  commit: (value) => isText(value) && new RegExp(`^${COMMIT}$`).test(value),
  topic: (value) => topicOf(value) !== null,
  page: (value) => Number.isSafeInteger(value) && value > 0,
};

function parseHeader(cursor) {
  const header = {};
  cursor.take(/^---$/, "the front matter");
  for (const [name, valid] of Object.entries(HEADER)) {
    const start = `${name}: `;
    try {
      header[name] = cursor.peek().startsWith(start) ? JSON.parse(cursor.peek().slice(start.length)) : undefined;
    } catch {
      // Left undefined, which no field allows.
    }
    if (!valid(header[name])) cursor.refuse(`the field ${name}`);
    cursor.take(/^/, name);
  }
  cursor.take(/^---$/, "the end of the front matter");
  return header;
}

function decoded(cursor, value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return cursor.refuse("a name as the export writes it");
  }
}

function parseReference(cursor) {
  const words = cursor.peek().slice("- References: ".length);
  const opening = [FOUND, NOT_FOUND].find((each) => words.startsWith(each));
  const names = opening ? [...words.matchAll(/`([^`]+)`/g)].map(([, name]) => decoded(cursor, name)) : [];
  if (words !== NOT_SEARCHED && !names.length) cursor.refuse("the item References");
  cursor.take(/^- References: /, "the item References");
  return { names, found: names.length ? opening === FOUND : null };
}

function parseCitation(cursor) {
  const [, path, commit, first, last, evidenceKind, atLatest, date] = SOURCE.exec(cursor.peek()) ?? cursor.refuse("the item Source");
  if (Number(first) > Number(last)) cursor.refuse("a line range");
  const citation = {
    path: decoded(cursor, path), commit, lines: [Number(first), Number(last)], evidenceKind,
    lastChanged: date ? { date, certainty: atLatest ? "no-later-than" : "known" } : null,
  };
  cursor.take(/^/, "the item Source");
  return citation;
}

function parseFact(cursor, topic) {
  const [, id] = cursor.take(/^## (F[1-9]\d*)$/, "a fact's heading, such as ## F1");
  cursor.take(/^$/, "an empty line");
  const [line] = cursor.take(/^.+$/, "the fact's statement");
  const statement = line.startsWith("\\") ? line.slice(1) : line;
  cursor.take(/^$/, "an empty line");
  cursor.take(/^- Evidence: /, "the item Evidence");
  const citations = [];
  do citations.push(parseCitation(cursor)); while (cursor.peek().startsWith("- Source: "));
  const reference = parseReference(cursor);
  const [, record] = cursor.take(new RegExp(`^- Confirmation: (?:${UNCONFIRMED}|${CONFIRMED}(https://[^\\s@<>()]+))$`), "the item Confirmation");
  let superseded = null;
  if (!cursor.done() && cursor.peek() !== "") {
    const [, cause, ids, reason] = cursor.take(SUPERSEDED, "the item Superseded");
    superseded = { cause, reason, replacements: ids ? ids.split(", ") : [] };
  }
  return { id, topic, statement, citations, reference, confirmation: record ?? null, superseded };
}

/**
 * Reads a page. The format is closed: the text must be exactly what renderExtractPage writes for the result, apart from line ends.
 * @param {string} text The file.
 * @returns {{page: PageData, lineRanges: Map<string, [number, number]>}} The page, and each fact's first and last line, from its heading to its last item.
 * @throws {Error} "line <n>: <what was expected>" at the first line that does not fit. The message holds no text from the file.
 */
export function parseExtractPage(text) {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const cursor = createCursor(lines);
  const hidden = lines.findIndex((line) => INVISIBLE.test(line));
  if (hidden !== -1) cursor.refuse("no control character", hidden);
  const page = { ...parseHeader(cursor), gap: null, facts: [] };
  cursor.take(/^$/, "an empty line");
  cursor.take(/^# /, "the page's heading");
  cursor.take(/^$/, "an empty line");
  if (cursor.peek() !== `> ${PRACTICE_STATEMENT}`) cursor.refuse("the statement that the page is evidence of practice and not a recommendation");
  cursor.take(/^/, "the statement");
  const lineRanges = new Map();
  while (!cursor.done()) {
    cursor.take(/^$/, "an empty line");
    if (cursor.peek() === "## Gap" && !page.gap && !page.facts.length) {
      cursor.take(/^/, "the gap");
      cursor.take(/^$/, "an empty line");
      const [line] = cursor.take(new RegExp(`^${GAP_OPENING}.+`), "what was examined for the gap");
      page.gap = { topic: page.topic, examined: line.slice(GAP_OPENING.length) };
      continue;
    }
    const first = cursor.number();
    const fact = parseFact(cursor, page.topic);
    page.facts.push(fact);
    lineRanges.set(fact.id, [first, cursor.number() - 1]);
  }
  const written = renderExtractPage(page).split("\n");
  for (let i = 0; i < Math.max(lines.length, written.length); i++) {
    if (lines[i] !== written[i]) cursor.refuse("exactly what the export writes for this page", i);
  }
  return { page, lineRanges };
}
