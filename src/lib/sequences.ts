import "server-only";

import type { Tx } from "@/lib/db";

/**
 * Gapless, concurrency-safe counters. The UPSERT takes a row lock that is held until the calling
 * transaction ends, so concurrent callers are serialized and a rolled-back transaction does not
 * consume a number. Must be called inside a transaction.
 */
export async function nextSequenceValue(tx: Tx, key: string): Promise<number> {
  const rows = await tx.$queryRaw<{ current_value: number }[]>`
    INSERT INTO number_sequences (key, current_value, updated_at)
    VALUES (${key}, 1, now())
    ON CONFLICT (key) DO UPDATE SET current_value = number_sequences.current_value + 1, updated_at = now()
    RETURNING current_value
  `;
  const value = rows[0]?.current_value;
  if (value === undefined) throw new Error(`Failed to allocate sequence value for ${key}`);
  return Number(value);
}

export function padSequence(value: number, width = 5): string {
  return String(value).padStart(width, "0");
}
