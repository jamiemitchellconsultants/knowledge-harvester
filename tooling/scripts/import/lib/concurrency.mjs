// Bounded concurrency with ordered results (Q10).

/**
 * Maps items through an async function with at most limit calls in flight, keeping input order in the result.
 * @template T, R
 * @param {T[]} items Inputs.
 * @param {number} limit Maximum concurrent calls (at least 1).
 * @param {(item: T, index: number) => Promise<R>} fn The mapper.
 * @returns {Promise<R[]>} Results in input order.
 * @throws {unknown} The first rejection, after in-flight calls settle.
 */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  let failure = null;
  const worker = async () => {
    while (failure === null && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index], index);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker);
  await Promise.all(workers);
  if (failure) throw failure.error;
  return results;
}
