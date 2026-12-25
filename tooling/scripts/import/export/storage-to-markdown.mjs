// Converts Confluence storage format to Markdown (C5). Anything it cannot express becomes a visible
// UnconvertedPlaceholder (B13); links and attachments go through resolvers chosen by the caller (B15, B59).
import { parseStorage } from "./storage-parser.mjs";

/** The text that starts every UnconvertedPlaceholder. */
export const PLACEHOLDER_PREFIX = "[unconverted: ";

/**
 * The placeholder text for an element or macro the converter cannot express (B13).
 * @param {string} name The macro name (for example "jira") or element name (for example "ac:task-list").
 * @returns {string} "[unconverted: <name>]".
 */
export function placeholder(name) {
  return `${PLACEHOLDER_PREFIX}${name}]`;
}

export { findPlaceholders } from "../lib/placeholders.mjs";

/**
 * @typedef {{kind: "page", title: string, spaceKey: string|null} | {kind: "url", href: string}} LinkTarget
 */

const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"];
const PANEL_MACROS = { info: "Info", note: "Note", warning: "Warning", tip: "Tip", panel: "Panel" };
const KNOWN_MACROS = new Set(["code", "expand", ...Object.keys(PANEL_MACROS)]);
// Pure wrappers: they carry layout or comment anchors, not content, so their children are kept.
const TRANSPARENT = new Set(["ac:layout", "ac:layout-section", "ac:layout-cell", "ac:inline-comment-marker"]);
const BLOCK_ELEMENTS = new Set(["p", ...HEADINGS, "ul", "ol", "table", "blockquote", "pre", "hr", "div", "section", "ac:structured-macro",
  "ac:layout", "ac:layout-section", "ac:layout-cell"]);

const isElement = (node, name) => node.type === "element" && node.name === name;
const childElement = (node, name) => node.children.find((child) => isElement(child, name)) ?? null;
const rawText = (node) => (node.type === "text" ? node.value : node.children.map(rawText).join(""));
const macroParameter = (macro, name) => {
  const parameter = macro.children.find((child) => isElement(child, "ac:parameter") && child.attrs["ac:name"] === name);
  return parameter ? rawText(parameter).trim() : null;
};

const WORD = /[\p{L}\p{N}]/u;

/**
 * Escapes text from a page so that Markdown shows it as it was typed: a backslash, a backtick, an asterisk, a square bracket, an opening angle bracket, a tilde, an ampersand that starts a character reference, and an underscore that is not inside a word.
 * @param {string} text Text on one line.
 * @returns {string} The text with a backslash before each of those.
 */
export function escapeInline(text) {
  return String(text)
    .replace(/[\\`*[\]<~]/g, "\\$&")
    .replace(/&(?=#?\w+;)/g, "\\&")
    .replace(/_/g, (underscore, index, whole) => (WORD.test(whole[index - 1] ?? "") && WORD.test(whole[index + 1] ?? "") ? underscore : "\\_"));
}

/**
 * Escapes what Markdown would read at the start of a line as a heading, a quote, a list item, a rule or a heading underline.
 * @param {string} text Text that starts a line, already through escapeInline; it may begin with white space.
 * @returns {string} The text with a backslash before the marker, or unchanged when it has none.
 */
export function escapeLineStart(text) {
  const [, lead, rest] = /^(\s*)([\s\S]*)$/.exec(text);
  const numbered = /^(\d{1,9})([.)])(?=\s|$)/.exec(rest);
  if (numbered) return `${lead}${numbered[1]}\\${rest.slice(numbered[1].length)}`;
  return /^(#{1,6}(\s|$)|>|[-+](\s|$)|(-{2,}|=+)\s*$)/.test(rest) ? `${lead}\\${rest}` : text;
}

/** Percent-encodes what would end a Markdown link destination early: white space, round and angle brackets, and a backslash. */
function destination(url) {
  return String(url).replace(/[\s()<>\\]/g, (c) => (c === "(" ? "%28" : c === ")" ? "%29" : encodeURIComponent(c)));
}

/** Text as an inline code span whose backticks outnumber any run of them in the text. */
function inlineCode(text) {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));
  const pad = longest ? " " : "";
  return `${"`".repeat(longest + 1)}${pad}${text}${pad}${"`".repeat(longest + 1)}`;
}

/** Wraps text in an inline marker, keeping surrounding spaces outside it. */
function wrap(text, marker) {
  const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  return core ? `${lead}${marker}${core}${marker}${trail}` : `${lead}${trail}`;
}

/** Tidies an inline run into paragraph text: single spaces, no space at the start or end of a line. */
function finishInline(text) {
  return text.split("\n").map((line) => line.replace(/ {2,}/g, " ").replace(/^[ \t]+|[ \t]+$/g, "")).join("\n").replace(/^\n+|\n+$/g, "");
}

/** Prefixes every line of a block; blank lines get the trimmed prefix. */
function prefixLines(text, first, rest = first) {
  return text.split("\n").map((line, index) => {
    const prefix = index === 0 ? first : rest;
    return line ? prefix + line : prefix.trimEnd();
  }).join("\n");
}

/**
 * Converts a storage body to Markdown.
 * Supported:
 * - p, h1–h6, strong/b, em/i, code, a, br, hr, blockquote, pre, ul/ol/li (nested by two spaces), table (GFM, first row as header);
 * - the code macro (fenced, with the first word of its language parameter); a fence, and an inline code span, is made longer than any run of backticks it holds;
 * - info, note, warning, tip and panel macros (blockquote, first line "**Info:**" and so on);
 * - the expand macro (a bold title line, then its body);
 * - ac:link to ri:page or ri:attachment, and ac:image of ri:attachment or ri:url.
 *
 * Every other ac:structured-macro becomes placeholder(<macro name>) as its own block. Any other ac: or ri: element becomes placeholder(<element name>) inline. Any other HTML element contributes its children.
 * Text from the page is escaped, so that Markdown reads none of it as markup: see escapeInline and escapeLineStart. That covers titles, file names and alternative texts where they become link text or a label. A link destination has its white space, brackets and backslashes percent-encoded.
 * Text whitespace collapses to single spaces outside code. Blocks are separated by one blank line, there is no trailing whitespace on any line, and the result ends with exactly one newline (or is "" for an empty body).
 * @param {string} xhtml The storage body.
 * @param {{resolveLink: (target: LinkTarget) => string, resolveAttachment: (filename: string) => string}} resolvers Link destinations chosen by the caller (B15, B59).
 * @returns {{markdown: string, placeholders: string[]}} The Markdown and the placeholder names in document order.
 */
export function convertStorage(xhtml, resolvers) {
  const placeholders = [];
  const unconverted = (name) => {
    placeholders.push(name);
    return placeholder(name);
  };

  /** Renders a list of nodes as blocks; runs of inline nodes become paragraphs. */
  const renderBlocks = (nodes) => {
    const blocks = [];
    let run = [];
    const flush = () => {
      const text = finishInline(renderInline(run));
      if (text) blocks.push(text);
      run = [];
    };
    for (const node of nodes) {
      if (node.type === "element" && BLOCK_ELEMENTS.has(node.name)) {
        flush();
        blocks.push(...renderBlock(node));
      } else {
        run.push(node);
      }
    }
    flush();
    return blocks.filter((block) => block !== "");
  };

  /** Renders one block-level element as zero or more blocks. */
  const renderBlock = (node) => {
    const { name } = node;
    if (name === "p") {
      const text = finishInline(renderInline(node.children));
      return text ? [text] : [];
    }
    if (HEADINGS.includes(name)) {
      // A run of "#" at the end would be read as the heading's closing sequence.
      const text = finishInline(renderInline(node.children)).replace(/\n/g, " ").replace(/(^|\s)(#+)$/, "$1\\$2");
      return text ? [`${"#".repeat(Number(name[1]))} ${text}`] : [];
    }
    if (name === "hr") return ["---"];
    if (name === "ul" || name === "ol") return [renderList(node)];
    if (name === "table") return [renderTable(node)];
    if (name === "blockquote") {
      const inner = renderBlocks(node.children).join("\n\n");
      return inner ? [prefixLines(inner, "> ")] : [];
    }
    if (name === "pre") return [fence(rawText(node), "")];
    if (name === "ac:structured-macro") return renderMacro(node);
    return renderBlocks(node.children);
  };

  const fence = (body, language) => {
    const text = body.replace(/\n+$/, "");
    const ticks = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(([run]) => run.length + 1)));
    return `${ticks}${/^[\w+#.-]+/.exec(language)?.[0] ?? ""}\n${text}\n${ticks}`;
  };

  /** Renders a structured macro as blocks. */
  const renderMacro = (macro) => {
    const name = (macro.attrs["ac:name"] ?? "").toLowerCase();
    const richBody = () => {
      const body = childElement(macro, "ac:rich-text-body");
      return body ? renderBlocks(body.children) : [];
    };
    if (name === "code") {
      const body = childElement(macro, "ac:plain-text-body");
      return [fence(body ? rawText(body) : "", macroParameter(macro, "language") ?? "")];
    }
    if (PANEL_MACROS[name]) {
      const label = (name === "panel" && macroParameter(macro, "title")) || PANEL_MACROS[name];
      const inner = [`**${escapeInline(label)}:**`, ...richBody()].join("\n");
      return [prefixLines(inner, "> ")];
    }
    if (name === "expand") {
      const title = macroParameter(macro, "title");
      return [...(title ? [`**${escapeInline(title)}**`] : []), ...richBody()];
    }
    return [unconverted(name || "ac:structured-macro")];
  };

  /** Renders ul or ol; nested content is indented to the item's text. */
  const renderList = (list) => {
    let number = 0;
    const items = [];
    for (const item of list.children) {
      if (!isElement(item, "li")) continue;
      number += 1;
      const marker = list.name === "ol" ? `${number}. ` : "- ";
      const blocks = renderBlocks(item.children);
      let body = "";
      blocks.forEach((block, index) => {
        if (index === 0) body = block;
        else body += (/^(- |\d+\. )/.test(block) ? "\n" : "\n\n") + block;
      });
      items.push(prefixLines(body, marker, " ".repeat(marker.length)));
    }
    return items.join("\n");
  };

  /** Renders a table as GFM, the first row as the header. */
  const renderTable = (table) => {
    const rows = [];
    const collect = (node) => {
      for (const child of node.children) {
        if (child.type !== "element") continue;
        if (child.name === "tr") rows.push(child.children.filter((cell) => isElement(cell, "td") || isElement(cell, "th")));
        else if (["thead", "tbody", "tfoot"].includes(child.name)) collect(child);
      }
    };
    collect(table);
    if (!rows.length) return "";
    const width = Math.max(...rows.map((row) => row.length), 1);
    const line = (cells) => `| ${cells.join(" | ")} |`;
    const text = rows.map((row) => {
      const cells = row.map((cell) => renderBlocks(cell.children).join(" ").replace(/\n+/g, " ").replace(/\|/g, "\\|"));
      while (cells.length < width) cells.push("");
      return line(cells);
    });
    return [text[0], line(Array(width).fill("---")), ...text.slice(1)].join("\n");
  };

  /** Renders nodes as inline Markdown (not yet tidied). A text node that starts a line has its block marker escaped. */
  const renderInline = (nodes) => {
    let out = "";
    for (const node of nodes) out += renderInlineNode(node, /(^|\n)[ \t]*$/.test(out));
    return out;
  };

  const renderInlineNode = (node, startsLine = false) => {
    if (node.type === "text") {
      const text = escapeInline(node.value.replace(/[ \t\r\n\f]+/g, " "));
      return startsLine ? escapeLineStart(text) : text;
    }
    const { name } = node;
    if (name === "br") return "\n";
    if (name === "strong" || name === "b") return wrap(renderInline(node.children), "**");
    if (name === "em" || name === "i") return wrap(renderInline(node.children), "*");
    if (name === "code") {
      const text = rawText(node);
      return text ? inlineCode(text) : "";
    }
    if (name === "a") {
      const text = renderInline(node.children).trim();
      const href = node.attrs.href;
      if (!href) return text;
      return `[${text || escapeInline(href)}](${destination(resolvers.resolveLink({ kind: "url", href }))})`;
    }
    if (name === "ac:link") return renderLink(node);
    if (name === "ac:image") return renderImage(node);
    if (name === "ac:structured-macro") {
      const blocks = renderMacro(node);
      return blocks.join("\n\n");
    }
    if (TRANSPARENT.has(name)) return renderInline(node.children);
    if (name.startsWith("ac:") || name.startsWith("ri:")) return unconverted(name);
    if (BLOCK_ELEMENTS.has(name)) return `\n\n${renderBlock(node).join("\n\n")}\n\n`;
    return renderInline(node.children);
  };

  /** Renders ac:link to a page, blog post or attachment. */
  const renderLink = (link) => {
    const bodyNode = childElement(link, "ac:plain-text-link-body") ?? childElement(link, "ac:link-body");
    const body = bodyNode ? finishInline(renderInline(bodyNode.children)).replace(/\n/g, " ") : "";
    const page = childElement(link, "ri:page") ?? childElement(link, "ri:blog-post");
    if (page) {
      const title = page.attrs["ri:content-title"] ?? "";
      const target = { kind: "page", title, spaceKey: page.attrs["ri:space-key"] ?? null };
      return `[${body || escapeInline(title)}](${destination(resolvers.resolveLink(target))})`;
    }
    const attachment = childElement(link, "ri:attachment");
    if (attachment) {
      const filename = attachment.attrs["ri:filename"] ?? "";
      return `[${body || escapeInline(filename)}](${destination(resolvers.resolveAttachment(filename))})`;
    }
    const other = link.children.find((child) => child.type === "element" && child.name.startsWith("ri:"));
    if (other) return unconverted(other.name);
    return body || escapeInline(link.attrs["ac:anchor"] ?? "");
  };

  /** Renders ac:image of an attachment or URL. */
  const renderImage = (image) => {
    const attachment = childElement(image, "ri:attachment");
    if (attachment) {
      const filename = attachment.attrs["ri:filename"] ?? "";
      return `![${escapeInline(image.attrs["ac:alt"] ?? filename)}](${destination(resolvers.resolveAttachment(filename))})`;
    }
    const url = childElement(image, "ri:url");
    if (url) {
      const href = url.attrs["ri:value"] ?? "";
      return `![${escapeInline(image.attrs["ac:alt"] ?? "")}](${destination(resolvers.resolveLink({ kind: "url", href }))})`;
    }
    return unconverted("ac:image");
  };

  const blocks = renderBlocks(parseStorage(xhtml).children);
  const markdown = blocks.join("\n\n").split("\n").map((line) => line.replace(/[ \t]+$/, "")).join("\n");
  return { markdown: markdown ? `${markdown}\n` : "", placeholders };
}
