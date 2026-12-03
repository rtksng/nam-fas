import "server-only";

import pg from "pg";

import { getEnv } from "@/config/env";
import type { Db } from "@/lib/db";
import { logger } from "@/lib/logger";

/**
 * Waking the admin app's background work from anywhere (docs/storefront-plan.md §2), with PostgreSQL's
 * own NOTIFY/LISTEN: the shop app never sends an email or handles a webhook itself, it writes the
 * outbox or the webhook event and signals; the admin app listens and starts the work at once, so a
 * customer's email still goes out within seconds. The workers' own timers stay the safety net.
 *
 * NOTIFY inside a transaction is delivered when it commits, and never when it rolls back, so a signal
 * always matches saved work. Any database user may NOTIFY and LISTEN: no extra right is needed.
 */

export const WORK_CHANNEL = "nam_fas_work";
/** email: the outbox; webhook: stored webhooks; order: the shop app’s order requests (checkout). */
export type WorkKind = "email" | "webhook" | "order";

/** Signals that `kind` work is waiting (inside the caller's transaction when `client` is one). */
export async function signalWork(client: Db, kind: WorkKind): Promise<void> {
  await client.$executeRaw`SELECT pg_notify(${WORK_CHANNEL}, ${kind})`;
}

type Handler = () => unknown;
const state = globalThis as unknown as {
  __workHandlers?: Map<WorkKind, Handler>;
  __workListener?: { client: pg.Client | null; stopped: boolean; retryMs: number } | null;
};
const handlers = (state.__workHandlers ??= new Map<WorkKind, Handler>());

/** Called by the workers (email sender, webhook processor) to be woken by signals of their kind. */
export function onWorkSignal(kind: WorkKind, handler: Handler): void {
  handlers.set(kind, handler);
}

function wake(kind: string): void {
  const handler = handlers.get(kind as WorkKind);
  if (!handler) return;
  Promise.resolve()
    .then(handler)
    .catch((error: unknown) => logger.error("work signal handler failed", { kind, error }));
}

/** Closes a listening connection without letting a late error event crash the process. */
async function close(client: pg.Client): Promise<void> {
  client.removeAllListeners();
  client.on("error", () => undefined);
  await client.end().catch(() => undefined);
}

/**
 * Listens for signals on a connection of its own (the admin app; started in instrumentation.ts), and
 * reconnects after an error with a growing wait (5 s up to a minute). After a reconnect every worker is
 * woken once, for anything signalled while the connection was down. Not in tests unless `force`. The
 * promise settles once the first connection listens (or has failed and a retry is planned).
 */
export function startWorkSignalListener(options: { force?: boolean } = {}): Promise<void> {
  if (state.__workListener || (getEnv().NODE_ENV === "test" && !options.force)) return Promise.resolve();
  const listener: { client: pg.Client | null; stopped: boolean; retryMs: number } = {
    client: null,
    stopped: false,
    retryMs: 5_000,
  };
  state.__workListener = listener;
  let reconnecting = false;

  const connect = async () => {
    if (listener.stopped) return;
    const client = new pg.Client({
      connectionString: getEnv().DATABASE_URL,
      options: "-c TimeZone=UTC",
      // A connection that died quietly (a router dropping idle connections) is noticed and replaced.
      keepAlive: true,
    });
    listener.client = client;
    const retry = () => {
      if (listener.stopped || listener.client !== client) return;
      listener.client = null;
      reconnecting = true;
      void close(client);
      setTimeout(() => void connect(), listener.retryMs).unref?.();
      listener.retryMs = Math.min(listener.retryMs * 2, 60_000);
    };
    client.on("error", (error) => {
      logger.warn("work signal listener lost its connection", { error });
      retry();
    });
    client.on("end", retry);
    client.on("notification", (message) => {
      if (message.channel === WORK_CHANNEL && message.payload) wake(message.payload);
    });
    try {
      await client.connect();
      await client.query(`LISTEN ${WORK_CHANNEL}`);
      listener.retryMs = 5_000;
      logger.info("listening for work signals", { channel: WORK_CHANNEL });
      if (reconnecting) {
        reconnecting = false;
        for (const kind of handlers.keys()) wake(kind);
      }
    } catch (error) {
      logger.warn("work signal listener could not connect", { error });
      retry();
    }
  };
  return connect();
}

/** Stops the listener (tests). */
export async function stopWorkSignalListener(): Promise<void> {
  const listener = state.__workListener;
  state.__workListener = null;
  if (!listener) return;
  listener.stopped = true;
  const client = listener.client;
  listener.client = null;
  if (client) await close(client);
}
