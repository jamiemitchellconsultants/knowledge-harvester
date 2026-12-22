import { posix, win32 } from "node:path";

function byteOrderMark(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  return null;
}

/**
 * Counts lines as Git does: one for each "\n", and one more for text after the last.
 * @param {string} text Decoded text.
 * @returns {number} The count; 0 for empty text.
 */
export function countLines(text) {
  let count = text && !text.endsWith("\n") ? 1 : 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) count++;
  return count;
}

/**
 * Decodes a source file without losing characters, or says why it cannot (B56). In order:
 * 1. the encoding a path rule names;
 * 2. a UTF-8 or UTF-16 byte order mark;
 * 3. strict UTF-8;
 * 4. Windows-1252, when there is no NUL byte and the result loses nothing.
 * A result loses text when the decoder fails, or it holds U+FFFD or a C1 control character other than U+0085. A named encoding that fails is not followed by a guess. A byte order mark is not part of the text.
 * @param {Buffer} bytes The file.
 * @param {string|null} named The encoding a rule names, or null.
 * @returns {{text: string, encoding: string} | {unsupported: string}} The text and the decoder's own name for the encoding, or the reason.
 */
export function decodeSource(bytes, named) {
  const label = named ?? byteOrderMark(bytes);
  const unknown = { unsupported: "not UTF-8, and its encoding could not be recognised; name it in a path rule" };
  for (const candidate of label ? [label] : ["utf-8", "windows-1252"]) {
    if (!label && candidate === "windows-1252" && bytes.includes(0)) return unknown;
    let decoder;
    try {
      decoder = new TextDecoder(candidate, { fatal: true });
    } catch {
      return { unsupported: "the encoding " + candidate + " is not one this tooling can decode" };
    }
    let text;
    try {
      text = decoder.decode(bytes);
    } catch {
      if (label) return { unsupported: "not valid " + label };
      continue;
    }
    // Do not reinterpret valid UTF-8 containing a replacement character as legacy text.
    if (/[\ufffd\u0080-\u0084\u0086-\u009f]/u.test(text)) return label ? { unsupported: "not valid " + label } : unknown;
    return { text, encoding: decoder.encoding };
  }
  return unknown;
}

/**
 * Why a tree entry or its bytes cannot be read as text, or null (B15). Reasons, in order:
 * - mode 160000: "submodule: another repository at <blob id>";
 * - mode 120000: "symbolic link out of the repository" or "symbolic link to <target>", from the link's text resolved against its folder;
 * - a Git LFS pointer, under 1024 bytes with the first line "version https://git-lfs.github.com/spec/v1": "held in Git LFS";
 * - a NUL byte in the first 8000 bytes with no UTF-16 byte order mark and no named encoding: "binary file".
 * @param {{path: string, mode: string, contentId: string|null, bytes: Buffer|null, named: string|null}} input The entry; bytes is null for a submodule.
 * @returns {string|null} The reason, or null when it can be decoded.
 */
export function unreadableReason({ path, mode, contentId, bytes, named }) {
  if (mode === "160000") return "submodule: another repository at " + contentId;
  if (mode === "120000") {
    const target = bytes.toString("utf8").replaceAll("\\", "/");
    const resolved = posix.join(posix.dirname(path), target);
    if (win32.isAbsolute(target) || resolved === ".." || resolved.startsWith("../")) return "symbolic link out of the repository";
    return "symbolic link to " + resolved;
  }
  if (bytes.length < 1024 && bytes.toString("utf8").split(/\r?\n/, 1)[0] === "version https://git-lfs.github.com/spec/v1") return "held in Git LFS";
  if (!named && !byteOrderMark(bytes)?.startsWith("utf-16") && bytes.subarray(0, 8000).includes(0)) return "binary file";
  return null;
}
