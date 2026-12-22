// The Confluence Cloud REST client (C4a): pagination, rate-limit waits, retries and redaction (Q3, Q7).

const RETRYABLE = new Set([429, 500, 502, 503, 504]);

/** Raised for an unsuccessful Confluence request. Its message holds the method, the path without the query, and the status; never a credential. */
export class ConfluenceError extends Error {
  /** @param {string} message Description. @param {{status: number|null, path: string}} details HTTP status (null for a network failure) and path. */
  constructor(message, details) {
    super(message);
    this.name = "ConfluenceError";
    this.status = details.status;
    this.path = details.path;
  }
}

/** The v2 collection for a content type: "blogposts" for a blog post, "pages" otherwise. */
const contentPath = (type) => (type === "blogpost" ? "blogposts" : "pages");

/**
 * The API base address for a group config's confluence section.
 * @param {{site: string, cloudId: string, auth: "scoped"|"basic"|"none"}} confluence The section.
 * @returns {string} "https://api.atlassian.com/ex/confluence/<cloudId>" for scoped tokens, or the site without a trailing slash for basic auth and for a loopback site read without credentials.
 */
export function confluenceBaseUrl(confluence) {
  if (confluence.auth === "basic" || confluence.auth === "none") return confluence.site.replace(/\/+$/, "");
  return `https://api.atlassian.com/ex/confluence/${confluence.cloudId}`;
}

/**
 * @typedef {object} ConfluenceClient
 * @property {number} concurrency The request concurrency limit.
 * @property {(path: string) => Promise<any>} getJson GET a JSON resource with retries.
 * @property {(path: string) => Promise<any[]>} getAll GET every page of a list by following _links.next.
 * @property {(path: string) => Promise<Buffer>} getBytes GET binary content with retries.
 * @property {(key: string) => Promise<{id: string, key: string}|null>} getSpaceByKey Space by key, or null when not visible.
 * @property {(id: string) => Promise<{id: string, key: string}>} getSpaceById Space by id.
 * @property {(spaceId: string) => Promise<any[]>} listSpacePages Pages in a space, statuses current, archived and draft.
 * @property {(id: string) => Promise<any>} getPage Page with its storage body and version.
 * @property {(id: string) => Promise<any[]>} listDescendants Every descendant of any type.
 * @property {(id: string) => Promise<string[]>} listAncestors Ancestor ids from the root down.
 * @property {(cql: string) => Promise<{id: string, type: string, status: string, title: string}[]>} searchCql Content matching a CQL query.
 * @property {(spaceId: string) => Promise<any[]>} listSpaceBlogPosts Blog posts in a space, statuses current and draft (B9).
 * @property {(id: string) => Promise<any>} getBlogPost Blog post with its storage body and version (B9).
 * @property {(id: string, type?: string) => Promise<any[]>} listAttachments A page's attachments, or a blog post's when type is "blogpost".
 * @property {(id: string, type?: string) => Promise<{id: string, body: {storage: {value: string}}}[]>} listFooterComments A page's footer comments with their storage bodies, or a blog post's when type is "blogpost" (B9).
 * @property {(downloadLink: string) => Promise<Buffer>} download An attachment's bytes from its downloadLink.
 */

/**
 * Creates a Confluence REST client.
 * Retries 429, 500, 502, 503, 504 and network errors up to maxRetries times. For 429 it waits at least Retry-After seconds when the header is numeric (Q7); otherwise it waits min(500 × 2^attempt, 30000) ms. Any other non-2xx status is not retried.
 * @param {{baseUrl: string, token?: string|null, email?: string|null, fetch?: typeof fetch, sleep?: (ms: number) => Promise<void>, maxRetries?: number, concurrency?: number}} options No Authorization header when token is null or absent, Bearer auth when email is null, Basic auth otherwise; maxRetries defaults to 5 and concurrency to 4.
 * @returns {ConfluenceClient} The client.
 */
export function createConfluenceClient({
  baseUrl, token = null, email = null, fetch = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), maxRetries = 5, concurrency = 4,
}) {
  const authorization = !token ? null : email ? `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}` : `Bearer ${token}`;
  const headers = authorization ? { authorization, accept: "application/json" } : { accept: "application/json" };
  const base = baseUrl.replace(/\/+$/, "");

  /** Performs a GET with retries and returns the successful response. */
  const request = async (path) => {
    const bare = path.split("?")[0];
    for (let attempt = 0; ; attempt += 1) {
      let response = null;
      try {
        response = await fetch(base + path, { headers });
      } catch {
        response = null;
      }
      if (response?.ok) return response;
      const status = response ? response.status : null;
      if (response && !RETRYABLE.has(status)) {
        throw new ConfluenceError(`GET ${bare} failed: HTTP ${status}`, { status, path: bare });
      }
      if (attempt >= maxRetries) {
        throw new ConfluenceError(`GET ${bare} failed after ${attempt + 1} attempts: ${status === null ? "network error" : `HTTP ${status}`}`, { status, path: bare });
      }
      const retryAfter = Number(response?.headers.get("retry-after"));
      const wait = status === 429 && Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter * 1000 : Math.min(500 * 2 ** attempt, 30000);
      await sleep(wait);
    }
  };

  const getJson = async (path) => (await request(path)).json();
  const getBytes = async (path) => Buffer.from(await (await request(path)).arrayBuffer());
  const getAll = async (path) => {
    const results = [];
    let next = path;
    while (next) {
      const page = await getJson(next);
      results.push(...(page.results ?? []));
      const link = page._links?.next;
      next = link ? (link.startsWith("/wiki") ? link : `/wiki${link}`) : null;
    }
    return results;
  };

  return {
    concurrency,
    getJson,
    getAll,
    getBytes,
    async getSpaceByKey(key) {
      const page = await getJson(`/wiki/api/v2/spaces?keys=${encodeURIComponent(key)}`);
      const space = page.results?.[0];
      return space ? { id: String(space.id), key: space.key } : null;
    },
    async getSpaceById(id) {
      const space = await getJson(`/wiki/api/v2/spaces/${id}`);
      return { id: String(space.id), key: space.key };
    },
    listSpacePages: (spaceId) => getAll(`/wiki/api/v2/spaces/${spaceId}/pages?status=current&status=archived&status=draft&limit=250`),
    getPage: (id) => getJson(`/wiki/api/v2/pages/${id}?body-format=storage`),
    listDescendants: (id) => getAll(`/wiki/api/v2/pages/${id}/descendants?limit=250`),
    async listAncestors(id) {
      return (await getAll(`/wiki/api/v2/pages/${id}/ancestors`)).map((ancestor) => String(ancestor.id));
    },
    async searchCql(cql) {
      const results = await getAll(`/wiki/rest/api/search?cql=${encodeURIComponent(cql)}&limit=100`);
      return results.map(({ content }) => ({ id: String(content.id), type: content.type, status: content.status, title: content.title }));
    },
    listSpaceBlogPosts: (spaceId) => getAll(`/wiki/api/v2/spaces/${spaceId}/blogposts?status=current&status=draft&limit=250`),
    getBlogPost: (id) => getJson(`/wiki/api/v2/blogposts/${id}?body-format=storage`),
    listAttachments: (id, type = "page") => getAll(`/wiki/api/v2/${contentPath(type)}/${id}/attachments?limit=250`),
    listFooterComments: (id, type = "page") => getAll(`/wiki/api/v2/${contentPath(type)}/${id}/footer-comments?body-format=storage&limit=250`),
    download: (downloadLink) => getBytes(`/wiki${downloadLink}`),
  };
}
