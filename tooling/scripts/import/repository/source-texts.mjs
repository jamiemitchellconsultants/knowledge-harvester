import { repeatsSource } from "../lib/content-scanner.mjs";
import { HelperError } from "./cli-support.mjs";
import { decodeSource } from "./source-text.mjs";

/** @typedef {import("./progress.mjs").RepositoryProgress} RepositoryProgress The saved export. */
/** @typedef {import("./source-reader.mjs").SourceReader} SourceReader The only way to the source's contents. */

const GROUP = 200;

/**
 * Reads the decoded texts of a run's readable paths, each once per command.
 * @param {{reader: SourceReader, progress: RepositoryProgress}} input The reader and the record.
 * @returns {{of: (path: string) => Promise<string>, all: () => Promise<Map<string, string>>}} One text, or every readable path's text.
 */
export function createSourceTexts({ reader, progress }) {
  const texts = new Map();
  let listed = false;
  async function load(paths) {
    const states = paths.filter((path) => !texts.has(path)).map((path) => progress.paths[path]);
    for (let i = 0; i < states.length; i += GROUP) {
      const group = states.slice(i, i + GROUP);
      const blobs = await reader.blobs(group.map(({ contentId }) => contentId));
      for (const { path, contentId, encoding } of group) {
        const { text } = decodeSource(blobs.get(contentId), encoding);
        if (text === undefined) throw new HelperError("A file that was readable at the start can no longer be decoded.");
        texts.set(path, text);
      }
    }
  }
  return {
    async of(path) {
      await load([path]);
      return texts.get(path);
    },
    async all() {
      const paths = Object.keys(progress.paths).filter((path) => progress.paths[path].outcome === null).sort();
      // A new clone may lack file contents. Listing the tree tells the reader which, so that it fetches them together.
      if (!listed && paths.some((path) => !texts.has(path))) await reader.tree(progress.run.commit);
      listed = true;
      await load(paths);
      return new Map(paths.map((path) => [path, texts.get(path)]));
    },
  };
}

/**
 * The first readable path of which a text repeats three or more lines (B27).
 * @param {string} text A text that would be recorded.
 * @param {ReturnType<typeof createSourceTexts>} texts The run's texts.
 * @returns {Promise<string|null>} The path, or null when nothing is copied.
 */
export async function copiedFrom(text, texts) {
  for (const [path, source] of await texts.all()) if (repeatsSource(text, source)) return path;
  return null;
}
