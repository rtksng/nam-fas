import "server-only";

import { getEnv } from "@/config/env";
import { logger } from "@/lib/logger";

import { notifyNewReturnRequests } from "@/modules/return-requests/return-requests.service";

import { issueDueWebsiteInvoices } from "./auto-invoices.service";
import { expireUnpaidOrders } from "./checkout-payments.service";
import { removeOldOrderRequests, requestOrderProcessing } from "./order-requests.service";

/**
 * The website orders' timer in the admin app (instrumentation.ts), every minute: order requests a signal
 * missed are carried out (they are usually done within a second of the shop app's signal), unpaid website
 * orders past their time are checked with Razorpay and cancelled, the owner is emailed about new return
 * requests, automatic invoices are issued, and once an hour finished requests older than 30 days are
 * removed.
 */

const TICK_MS = 60_000;
const CLEANUP_EVERY_TICKS = 60;

interface WorkerState {
  timer: ReturnType<typeof setInterval> | null;
  ticks: number;
  busy: boolean;
}

const state: WorkerState = ((globalThis as unknown as { __checkoutWorker?: WorkerState }).__checkoutWorker ??= {
  timer: null,
  ticks: 0,
  busy: false,
});

async function tick(): Promise<void> {
  state.ticks += 1;
  if (state.busy) return;
  state.busy = true;
  try {
    await requestOrderProcessing();
    await expireUnpaidOrders();
    await notifyNewReturnRequests();
    await issueDueWebsiteInvoices();
    if (state.ticks % CLEANUP_EVERY_TICKS === 0) {
      const removed = await removeOldOrderRequests();
      if (removed > 0) logger.info("old order requests removed", { count: removed });
    }
  } catch (error) {
    logger.error("checkout checks failed", { error });
  } finally {
    state.busy = false;
  }
}

/** Starts the timer once per process (the admin app; not in tests). */
export function startCheckoutWorker(): void {
  if (state.timer || getEnv().NODE_ENV === "test") return;
  state.timer = setInterval(() => void tick(), TICK_MS);
  state.timer.unref?.();
  setTimeout(() => void tick(), 15_000).unref?.();
  logger.info("checkout worker started", { intervalSeconds: TICK_MS / 1000 });
}
