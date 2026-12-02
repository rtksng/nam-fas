import "server-only";

import { db } from "@/lib/db";
import { RateLimitError } from "@/lib/errors";

/**
 * Two rate limiters:
 * - `consumeDbRateLimit`: fixed-window counters in PostgreSQL (shared by all app instances) — used for
 *   login attempts and other security-sensitive endpoints.
 * - `consumeMemoryRateLimit`: in-process sliding window for general API traffic (cheap; per instance).
 */

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  retryAfterSeconds: number;
}

function windowStart(now: number, windowSeconds: number): Date {
  const windowMs = windowSeconds * 1000;
  return new Date(Math.floor(now / windowMs) * windowMs);
}

/** Atomically increments the counter for `key` in the current window and reports whether it is within `limit`. */
export async function consumeDbRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
  now = Date.now(),
): Promise<RateLimitResult> {
  const start = windowStart(now, windowSeconds);
  const expiresAt = new Date(start.getTime() + windowSeconds * 1000);
  const rows = await db.$queryRaw<{ count: number }[]>`
    INSERT INTO rate_limit_buckets (key, window_start, count, expires_at)
    VALUES (${key}, ${start}, 1, ${expiresAt})
    ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limit_buckets.count + 1
    RETURNING count
  `;
  const count = Number(rows[0]?.count ?? 1);
  // Opportunistic cleanup of expired buckets (cheap, indexed).
  if (Math.random() < 0.02) {
    void db.rateLimitBucket
      .deleteMany({ where: { expiresAt: { lt: new Date(now - 3_600_000) } } })
      .catch(() => undefined);
  }
  return {
    allowed: count <= limit,
    count,
    limit,
    retryAfterSeconds: Math.max(1, Math.ceil((expiresAt.getTime() - now) / 1000)),
  };
}

/** Reads the current window count without incrementing. */
export async function peekDbRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
  now = Date.now(),
): Promise<RateLimitResult> {
  const start = windowStart(now, windowSeconds);
  const bucket = await db.rateLimitBucket.findUnique({ where: { key_windowStart: { key, windowStart: start } } });
  const count = bucket?.count ?? 0;
  const expiresAt = start.getTime() + windowSeconds * 1000;
  return { allowed: count < limit, count, limit, retryAfterSeconds: Math.max(1, Math.ceil((expiresAt - now) / 1000)) };
}

export async function resetDbRateLimit(key: string): Promise<void> {
  await db.rateLimitBucket.deleteMany({ where: { key } });
}

/**
 * Gives back one unit of the current window (never below zero): for limits that count every attempt
 * up front and should only keep counting the failed ones.
 */
export async function refundDbRateLimit(key: string, windowSeconds: number, now = Date.now()): Promise<void> {
  const start = windowStart(now, windowSeconds);
  await db.$executeRaw`
    UPDATE rate_limit_buckets SET count = GREATEST(count - 1, 0)
    WHERE key = ${key} AND window_start = ${start}
  `;
}

// ───────────── In-memory sliding window ─────────────

const memoryBuckets = new Map<string, number[]>();
const MAX_MEMORY_KEYS = 10_000;

export function consumeMemoryRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
  now = Date.now(),
): RateLimitResult {
  const windowMs = windowSeconds * 1000;
  const timestamps = (memoryBuckets.get(key) ?? []).filter((timestamp) => now - timestamp < windowMs);
  timestamps.push(now);
  memoryBuckets.set(key, timestamps);
  if (memoryBuckets.size > MAX_MEMORY_KEYS) {
    const oldestKey = memoryBuckets.keys().next().value;
    if (oldestKey !== undefined) memoryBuckets.delete(oldestKey);
  }
  const oldest = timestamps[0] ?? now;
  return {
    allowed: timestamps.length <= limit,
    count: timestamps.length,
    limit,
    retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)),
  };
}

export function assertRateLimit(result: RateLimitResult, message?: string): void {
  if (!result.allowed) throw new RateLimitError(result.retryAfterSeconds, message);
}

/** For tests. */
export function clearMemoryRateLimits(): void {
  memoryBuckets.clear();
}
