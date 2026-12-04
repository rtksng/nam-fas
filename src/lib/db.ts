import "server-only";

import { PrismaPg } from "@prisma/adapter-pg";

import { getEnv } from "@/config/env";
import { Prisma, PrismaClient } from "@/generated/prisma/client";

/** Transaction client type accepted by `(tx)` service helpers. */
export type Tx = Prisma.TransactionClient;
/** Either the root client or a transaction client. */
export type Db = PrismaClient | Tx;

/**
 * Server-side limits of every app connection. No statement of the apps runs anywhere near 30 seconds
 * (the slowest, a year's dashboard on 40,000 orders, takes about half a second), so one that does is
 * stuck and is stopped instead of holding a pooled connection; a transaction left open and idle for a
 * minute (its request gone) is ended so its row locks are released. Backups and migrations use their own
 * connections and are not affected.
 */
export const SESSION_LIMITS = {
  statementTimeoutMs: 30_000,
  idleInTransactionTimeoutMs: 60_000,
} as const;

function createPrismaClient(): PrismaClient {
  const env = getEnv();
  const adapter = new PrismaPg({
    connectionString: env.DATABASE_URL,
    max: env.DATABASE_POOL_MAX,
    // adapter-pg mis-reads timestamptz unless the session time zone is UTC.
    options: [
      "-c TimeZone=UTC",
      `-c statement_timeout=${SESSION_LIMITS.statementTimeoutMs}`,
      `-c idle_in_transaction_session_timeout=${SESSION_LIMITS.idleInTransactionTimeoutMs}`,
    ].join(" "),
    // Names the app in pg_stat_activity (which app holds which connections).
    application_name: `nam-fas-${env.APP_SURFACE}`,
    // The pg pool waits forever for a free connection by default.
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
  });
  return new PrismaClient({
    adapter,
    log: env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
}

const globalForPrisma = globalThis as unknown as { __prisma?: PrismaClient };

/** Lazily-created singleton (reused across hot reloads in development). */
export function getDb(): PrismaClient {
  if (!globalForPrisma.__prisma) {
    globalForPrisma.__prisma = createPrismaClient();
  }
  return globalForPrisma.__prisma;
}

/**
 * Shared Prisma client. A Proxy defers creation until first use so importing this module never
 * requires environment variables (e.g. during `next build`).
 */
export const db: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, property) {
    const client = getDb();
    const value = Reflect.get(client, property, client);
    return typeof value === "function" ? value.bind(client) : value;
  },
});

/** Options for `withTransaction` (any field overrides the project default). */
export interface TransactionOptions {
  maxWait?: number;
  timeout?: number;
  isolationLevel?: Prisma.TransactionIsolationLevel;
}

export const DEFAULT_TX_OPTIONS = {
  maxWait: 5_000,
  timeout: 15_000,
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
} as const satisfies TransactionOptions;

/** Runs `fn` in an interactive transaction with the project defaults. */
export function withTransaction<T>(fn: (tx: Tx) => Promise<T>, options: TransactionOptions = {}): Promise<T> {
  return getDb().$transaction(fn, { ...DEFAULT_TX_OPTIONS, ...options });
}
