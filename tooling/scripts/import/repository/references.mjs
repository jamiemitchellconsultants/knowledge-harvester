const pattern = (name) => new RegExp(`(?<![\\p{L}\\p{N}_])${RegExp.escape(name)}(?![\\p{L}\\p{N}_])`, "iu");

/**
 * Whether a text refers to a name: the name as a whole word, ignoring case. A word's neighbours are letters, digits and underscores, so "BILL" is found in "BILL-CALC".
 * @param {string} text The text.
 * @param {string} name The name.
 * @returns {boolean} True when it does.
 */
export function refersTo(text, name) {
  return pattern(name).test(text);
}

/**
 * The names to search for a given name: itself and, when it looks like a file name or path, its last part with and without its extension.
 * @param {string} name A file, module or thing.
 * @returns {string[]} One to three names, without repeats and none shorter than 2 characters; none when the name itself is too short to search for.
 */
export function searchNames(name) {
  const file = name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1);
  return [...new Set([name, file, file.replace(/\.[^.\s]+$/, "")])].filter((part) => part.length >= 2);
}

/**
 * The readable paths, other than those left out, that refer to any of the names (B54).
 * @param {{names: string[], except: string[], texts: Map<string, string>}} input The names, the paths the fact itself cites, and every readable path's text.
 * @returns {string[]} Paths, sorted.
 */
export function findReferences({ names, except, texts }) {
  const patterns = [...new Set(names.flatMap(searchNames))].map(pattern);
  return [...texts].filter(([path, text]) => !except.includes(path) && patterns.some((each) => each.test(text)))
    .map(([path]) => path).sort();
}
