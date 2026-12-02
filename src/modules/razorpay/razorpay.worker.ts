import "server-only";

import { getEnv } from "@/config/env";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { getRazorpayConfig } from "@/lib/payments/razorpay";

import { dueGatewayRefunds, refreshGatewayRefund } from "./gateway-refunds.service";
import { refreshPaymentLink, settleStaleCreatingLink } from "./payment-links.service";
import { runDueReconciliation } from "./reconciliation.service";

/**
 * The Razorpay background worker, started once per server process on the admin app (instrumentation.ts)
 * when the keys are set. Stored webhooks have their own worker (modules/webhooks); every 5 minutes this one
 * catches up on anything a missing webhook would have told it:
 * - links whose creation got no answer are settled (found by their reference, or marked failed);
 * - open links are read from Razorpay (often while no webhook is set up, rarely once it is);
 * - unanswered refund requests are sent again with their idempotency key, and refunds on their way are
 *   read again;
 * - from 2 am business time, yesterday is compared with Razorpay once (reconciliation.service).
 */

/** The checks below run this often (stored webhooks have their own worker: modules/webhooks). */
const TICK_MS = 5 * 60_000;
/** A link still being created after this got no answer from Razorpay. */
const CREATING_GRACE_MS = 2 * 60_000;
/** How often an open link or a refund on its way is read from Razorpay. */
const CHECK_EVERY_MS = { withWebhook: 2 * 60 * 60_000, withoutWebhook: 10 * 60_000 } as const;
const BATCH = 20;

export interface RazorpaySweepSummary {
  linksSettled: number;
  linksChecked: number;
  refundsChecked: number;
  errors: number;
}

async function each(
  ids: string[],
  summary: RazorpaySweepSummary,
  label: string,
  work: (id: string) => Promise<unknown>,
) {
  let done = 0;
  for (const id of ids) {
    try {
      await work(id);
      done += 1;
    } catch (error) {
      summary.errors += 1;
      logger.warn("razorpay check failed", { what: label, id, error });
    }
  }
  return done;
}

/** One round of the checks above (also run by the tests). */
export async function runRazorpaySweep(now: Date = new Date()): Promise<RazorpaySweepSummary> {
  const summary: RazorpaySweepSummary = {
    linksSettled: 0,
    linksChecked: 0,
    refundsChecked: 0,
    errors: 0,
  };
  const config = getRazorpayConfig();
  if (!config) return summary;
  const every = config.webhookSecret ? CHECK_EVERY_MS.withWebhook : CHECK_EVERY_MS.withoutWebhook;

  const creating = await db.paymentLink.findMany({
    where: { status: "CREATING", createdAt: { lt: new Date(now.getTime() - CREATING_GRACE_MS) } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: BATCH,
  });
  summary.linksSettled = await each(
    creating.map((row) => row.id),
    summary,
    "creating link",
    settleStaleCreatingLink,
  );

  const open = await db.paymentLink.findMany({
    where: {
      status: "ACTIVE",
      OR: [{ checkedAt: null }, { checkedAt: { lt: new Date(now.getTime() - every) } }, { expiresAt: { lt: now } }],
    },
    select: { id: true },
    orderBy: { checkedAt: { sort: "asc", nulls: "first" } },
    take: BATCH,
  });
  summary.linksChecked = await each(
    open.map((row) => row.id),
    summary,
    "open link",
    (id) => refreshPaymentLink(id),
  );

  summary.refundsChecked = await each(await dueGatewayRefunds(now, every, BATCH), summary, "refund", (id) =>
    refreshGatewayRefund(id),
  );

  if (Object.values(summary).some((value) => value > 0)) logger.info("razorpay checks done", { ...summary });
  return summary;
}

interface WorkerState {
  timer: ReturnType<typeof setInterval> | null;
  ticks: number;
  sweeping: boolean;
}

const state: WorkerState = ((globalThis as unknown as { __razorpayWorker?: WorkerState }).__razorpayWorker ??= {
  timer: null,
  ticks: 0,
  sweeping: false,
});

async function tick(): Promise<void> {
  state.ticks += 1;
  if (state.sweeping) return;
  state.sweeping = true;
  try {
    await runRazorpaySweep();
  } catch (error) {
    logger.error("razorpay checks failed", { error });
  }
  try {
    const outcome = await runDueReconciliation();
    if (outcome === "RAN" || outcome === "FAILED") logger.info("razorpay daily reconciliation", { outcome });
  } catch (error) {
    logger.error("razorpay daily reconciliation failed", { error });
  } finally {
    state.sweeping = false;
  }
}

/** Starts the worker once per process (not in tests, not without Razorpay keys). */
export function startRazorpayWorker(): void {
  const config = getRazorpayConfig();
  if (state.timer || getEnv().NODE_ENV === "test" || !config) return;
  state.timer = setInterval(() => void tick(), TICK_MS);
  state.timer.unref?.();
  // Anything left from before a restart is caught up shortly after start-up.
  setTimeout(() => void tick(), 15_000).unref?.();
  if (getEnv().NODE_ENV === "production" && config.mode === "test") {
    logger.warn("Razorpay is using test keys: no real money moves until live keys are set");
  }
  logger.info("razorpay worker started", { mode: config.mode, webhook: config.webhookSecret !== null });
}
