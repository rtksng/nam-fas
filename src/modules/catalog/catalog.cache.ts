import "server-only";

import { db } from "@/lib/db";

/**
 * The shop app's catalog cache (docs/storefront-plan.md §4): answers kept in this process's memory,
 * keyed by the catalog version.
 *
 * - The admin app runs in another process, so it cannot clear this cache (Next.js `revalidateTag` only
 *   reaches its own process). Instead, database triggers bump `catalog_state.version` as the transaction
 *   that changes a product, variant, photo, category or the shop settings commits, and every lookup here
 *   reads the version first: an edit shows on the website with the next request.
 * - Each answer is also kept at most a minute, so stock statuses (not versioned: orders change stock all
 *   the time) are at most a minute old, and nothing outlives a restored backup by more than that.
 * - At most `MAX_ENTRIES` answers (oldest dropped first); concurrent misses for one key share one load.
 *   Cached values are shared between requests: treat them as read-only.
 */

const TTL_MS = 60_000;
const MAX_ENTRIES = 500;

interface Entry {
  value: unknown;
  expiresAt: number;
}

interface CacheState {
  version: string | null;
  entries: Map<string, Entry>;
  loading: Map<string, Promise<unknown>>;
}

const state: CacheState = ((globalThis as unknown as { __catalogCache?: CacheState }).__catalogCache ??= {
  version: null,
  entries: new Map(),
  loading: new Map(),
});

/** The current catalog version ("0" before the first catalog change of a fresh database). */
export async function catalogVersion(): Promise<string> {
  const row = await db.catalogState.findUnique({ where: { id: 1 }, select: { version: true } });
  return row ? row.version.toString() : "0";
}

/** `load()`'s answer for `key` at the current catalog version, from memory when it is fresh. */
export async function cachedCatalog<T>(key: string, load: () => Promise<T>): Promise<T> {
  const version = await catalogVersion();
  if (version !== state.version) {
    // Answers of another version are never read again: free them at once.
    state.version = version;
    state.entries.clear();
  }
  const fullKey = `${version}|${key}`;
  const hit = state.entries.get(fullKey);
  if (hit && hit.expiresAt > Date.now()) {
    // Most recently used last, so the oldest is dropped first.
    state.entries.delete(fullKey);
    state.entries.set(fullKey, hit);
    return hit.value as T;
  }
  if (hit) state.entries.delete(fullKey);

  const pending = state.loading.get(fullKey);
  if (pending) return pending as Promise<T>;
  const loading = load()
    .then((value) => {
      if (state.version === version) {
        state.entries.set(fullKey, { value, expiresAt: Date.now() + TTL_MS });
        while (state.entries.size > MAX_ENTRIES) {
          const oldest = state.entries.keys().next().value;
          if (oldest === undefined) break;
          state.entries.delete(oldest);
        }
      }
      return value;
    })
    .finally(() => state.loading.delete(fullKey));
  state.loading.set(fullKey, loading);
  return loading;
}

/** Empties the cache (tests: each starts from an empty database whose version starts again). */
export function clearCatalogCache(): void {
  state.version = null;
  state.entries.clear();
  state.loading.clear();
}
