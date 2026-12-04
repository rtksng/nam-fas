import "server-only";

import { IDEMPOTENCY } from "@/config/constants";
import type { Db, Tx } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { sha256Hex } from "@/lib/security/request";

/**
 * Idempotency for critical POST operations, executed INSIDE the business transaction:
 * 1. take a transaction-scoped advisory lock on scope:key (serializes concurrent duplicates),
 * 2. replay the stored response if the key was used before (same request hash), or reject reuse with a
 *    different payload,
 * 3. otherwise run the operation and store its JSON result in the same transaction.
 * If the operation throws, nothing is stored and the key can be retried.
 */

export interface IdempotencyContext {
  scope: string;
  key: string;
  requestHash: string;
}

export interface IdempotentResult<T> {
  data: T;
  replayed: boolean;
  status: number;
}

export class IdempotencyKeyReusedError extends AppError {
  constructor() {
    super("IDEMPOTENCY_KEY_REUSED", 422, "This Idempotency-Key was already used for a different request.");
  }
}

/** Stable hash of a request: method + path + canonical JSON body. */
export function hashRequest(method: string, path: string, body: unknown): string {
  return sha256Hex(`${method.toUpperCase()} ${path}\n${canonicalJson(body)}`);
}

function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, inner]) => inner !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, inner]) => `${JSON.stringify(key)}:${canonicalJson(inner)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Converts a result into plain JSON (dates → ISO strings) exactly as the API would serialize it. */
export function toJsonValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export async function runIdempotent<T>(
  tx: Tx,
  idempotency: IdempotencyContext | undefined,
  operation: () => Promise<T>,
  successStatus = 201,
): Promise<IdempotentResult<T>> {
  if (!idempotency) {
    return { data: await operation(), replayed: false, status: successStatus };
  }
  const { scope, key, requestHash } = idempotency;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${scope}:${key}`}, 0))`;

  const existing = await tx.idempotencyRecord.findUnique({ where: { scope_key: { scope, key } } });
  if (existing) {
    if (existing.requestHash !== requestHash) throw new IdempotencyKeyReusedError();
    return { data: existing.responseBody as T, replayed: true, status: existing.responseStatus };
  }

  const data = toJsonValue(await operation());
  await tx.idempotencyRecord.create({
    data: {
      scope,
      key,
      requestHash,
      responseStatus: successStatus,
      responseBody: data as object,
      expiresAt: new Date(Date.now() + IDEMPOTENCY.retentionHours * 3_600_000),
    },
  });
  return { data, replayed: false, status: successStatus };
}

/** Deletes expired idempotency records (the admin app's checkout worker, once an hour). */
export async function purgeExpiredIdempotencyRecords(client: Db): Promise<number> {
  const result = await client.idempotencyRecord.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  return result.count;
}
