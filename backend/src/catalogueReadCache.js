/**
 * Creates a bounded, short-lived cache for public catalogue collection reads.
 * Identical concurrent requests share one Firestore read.
 */
export function createCachedCollectionReader({
  readCollection,
  ttlMs = 10_000,
  maxEntries = 250,
  now = Date.now,
} = {}) {
  if (typeof readCollection !== "function") {
    throw new TypeError("A collection reader is required.");
  }
  if (!Number.isInteger(ttlMs) || ttlMs < 1) {
    throw new TypeError("Cache TTL must be a positive integer.");
  }
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new TypeError("Cache capacity must be a positive integer.");
  }

  const entries = new Map();

  return async function readCachedCollection(collectionName, filters = []) {
    const key = JSON.stringify([collectionName, filters]);
    const currentTime = now();

    for (const [entryKey, entry] of entries) {
      if (!entry.pending && entry.expiresAt <= currentTime) entries.delete(entryKey);
    }

    const existing = entries.get(key);
    if (existing) {
      // Refresh insertion order for simple LRU eviction.
      entries.delete(key);
      entries.set(key, existing);
      return existing.promise;
    }

    while (entries.size >= maxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }

    const entry = { pending: true, expiresAt: Number.POSITIVE_INFINITY, promise: null };
    entry.promise = Promise.resolve()
      .then(() => readCollection(collectionName, filters))
      .then((documents) => {
        entry.pending = false;
        entry.expiresAt = now() + ttlMs;
        return documents;
      })
      .catch((error) => {
        if (entries.get(key) === entry) entries.delete(key);
        throw error;
      });

    entries.set(key, entry);
    return entry.promise;
  };
}


/**
 * Creates a bounded TTL cache for cursor-based Firestore page reads.
 * The complete query scope, filters and cursor are part of the cache key.
 */
export function createCachedCollectionPageReader({
  readCollectionPage,
  ttlMs = 10_000,
  maxEntries = 250,
  now = Date.now,
} = {}) {
  if (typeof readCollectionPage !== "function") throw new TypeError("A paginated collection reader is required.");
  if (!Number.isInteger(ttlMs) || ttlMs < 1) throw new TypeError("Cache TTL must be a positive integer.");
  if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new TypeError("Cache capacity must be a positive integer.");

  const entries = new Map();
  return async function readCachedCollectionPage(collectionName, options = {}) {
    const key = JSON.stringify([collectionName, options]);
    const currentTime = now();
    for (const [entryKey, entry] of entries) {
      if (!entry.pending && entry.expiresAt <= currentTime) entries.delete(entryKey);
    }
    const existing = entries.get(key);
    if (existing) {
      entries.delete(key);
      entries.set(key, existing);
      return existing.promise;
    }
    while (entries.size >= maxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
    const entry = { pending: true, expiresAt: Number.POSITIVE_INFINITY, promise: null };
    entry.promise = Promise.resolve()
      .then(() => readCollectionPage(collectionName, options))
      .then((page) => {
        entry.pending = false;
        entry.expiresAt = now() + ttlMs;
        return page;
      })
      .catch((error) => {
        if (entries.get(key) === entry) entries.delete(key);
        throw error;
      });
    entries.set(key, entry);
    return entry.promise;
  };
}
