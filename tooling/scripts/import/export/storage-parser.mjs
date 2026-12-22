// A tolerant parser for Confluence storage format (XHTML with ac: and ri: namespaces), used by the
// Markdown converter (C5). It never throws: malformed input produces the best tree it can.

/**
 * @typedef {{type: "element", name: string, attrs: Record<string, string>, children: StorageNode[]}} StorageElement
 * @typedef {{type: "text", value: string}} StorageText
 * @typedef {StorageElement | StorageText} StorageNode
 */

/** Elements that never have children. */
export const VOID_ELEMENTS = ["br", "hr", "img", "col", "ri:page", "ri:attachment", "ri:url", "ri:user", "ri:space"];

const NAMED_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

/** Decodes the entities storage format uses; unknown entities are left as they are. */
function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[ref.toLowerCase()] ?? whole;
  });
}

/** Finds the end of a start tag: the next ">" not inside quotes, or -1. */
function tagEnd(xhtml, from) {
  let quote = null;
  for (let i = from; i < xhtml.length; i += 1) {
    const c = xhtml[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === ">") {
      return i;
    }
  }
  return -1;
}

/**
 * Parses Confluence storage format (XHTML with ac: and ri: namespaces) into a tree. Never throws.
 * - Element and attribute names keep their prefix, lower-cased.
 * - Entities (&amp; &lt; &gt; &quot; &apos; &#39; &nbsp; and numeric forms) are decoded in text and attributes.
 * - CDATA becomes text, unchanged.
 * - Comments and processing instructions are dropped.
 * - A self-closing tag or a VOID_ELEMENTS tag has no children.
 * - A closing tag closes the nearest open element of that name; open elements left at the end are closed.
 * - A closing tag with no open match is ignored.
 * @param {string} xhtml The storage body.
 * @returns {StorageElement} A root element named "#root".
 */
export function parseStorage(xhtml) {
  const source = typeof xhtml === "string" ? xhtml : "";
  const root = { type: "element", name: "#root", attrs: {}, children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const addText = (value) => {
    if (!value) return;
    const children = top().children;
    const last = children[children.length - 1];
    if (last && last.type === "text") last.value += value;
    else children.push({ type: "text", value });
  };

  let i = 0;
  while (i < source.length) {
    const lt = source.indexOf("<", i);
    if (lt === -1) {
      addText(decodeEntities(source.slice(i)));
      break;
    }
    addText(decodeEntities(source.slice(i, lt)));

    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      i = end === -1 ? source.length : end + 3;
    } else if (source.startsWith("<![CDATA[", lt)) {
      const end = source.indexOf("]]>", lt + 9);
      addText(source.slice(lt + 9, end === -1 ? source.length : end));
      i = end === -1 ? source.length : end + 3;
    } else if (source.startsWith("<?", lt) || source.startsWith("<!", lt)) {
      const end = source.indexOf(">", lt + 2);
      i = end === -1 ? source.length : end + 1;
    } else if (source[lt + 1] === "/") {
      const end = source.indexOf(">", lt + 2);
      const name = source.slice(lt + 2, end === -1 ? source.length : end).trim().toLowerCase();
      for (let depth = stack.length - 1; depth > 0; depth -= 1) {
        if (stack[depth].name === name) {
          stack.length = depth;
          break;
        }
      }
      i = end === -1 ? source.length : end + 1;
    } else {
      const nameMatch = /^[^\s/>]+/.exec(source.slice(lt + 1));
      if (!nameMatch) {
        addText("<");
        i = lt + 1;
        continue;
      }
      const end = tagEnd(source, lt + 1);
      const inner = source.slice(lt + 1 + nameMatch[0].length, end === -1 ? source.length : end);
      const name = nameMatch[0].toLowerCase();
      const attrs = {};
      for (const match of inner.matchAll(/([^\s=\/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
        attrs[match[1].toLowerCase()] = decodeEntities(match[3] ?? match[4] ?? "");
      }
      const element = { type: "element", name, attrs, children: [] };
      top().children.push(element);
      const selfClosing = /\/\s*$/.test(inner);
      if (!selfClosing && !VOID_ELEMENTS.includes(name)) stack.push(element);
      i = end === -1 ? source.length : end + 1;
    }
  }
  return root;
}
