// Verifies the freeze (C5, B6): every exported page must still be at the version that was exported.
import { mapLimit } from "../lib/concurrency.mjs";

/**
 * Re-reads each exported page's current version and lists those that changed (B6).
 * A page that cannot be read, because it was deleted or restricted or Confluence kept failing, is listed too, with the reason as unreadable.
 * Reads exactly "/wiki/api/v2/pages/<id>", or "/wiki/api/v2/blogposts/<id>" for a blog post (no query), with client.getJson, client.concurrency at a time.
 * @param {import("./confluence-client.mjs").ConfluenceClient} client The client.
 * @param {{id: string, title: string, version: number, type?: string}[]} pages The exported pages and blog posts.
 * @returns {Promise<{id: string, title: string, exportedVersion: number, currentVersion: number|null, unreadable?: string}[]>} The pages that changed or could not be read, in input order; currentVersion is null for one that could not be read.
 */
export async function verifyFreeze(client, pages) {
  const current = await mapLimit(pages, client.concurrency, async (page) => {
    try {
      return { version: (await client.getJson(`/wiki/api/v2/${page.type === "blogpost" ? "blogposts" : "pages"}/${page.id}`)).version?.number };
    } catch (error) {
      return { version: null, unreadable: error.message };
    }
  });
  return pages
    .map((page, index) => ({
      id: page.id, title: page.title, exportedVersion: page.version, currentVersion: current[index].version,
      ...(current[index].unreadable ? { unreadable: current[index].unreadable } : {}),
    }))
    .filter((page) => page.unreadable || page.currentVersion !== page.exportedVersion);
}
