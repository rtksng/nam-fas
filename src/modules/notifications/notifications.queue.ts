import "server-only";

import { after } from "next/server";

import { getEnv } from "@/config/env";
import type { Tx } from "@/lib/db";
import { isEmailConfigured } from "@/lib/email/mailer";
import { logger } from "@/lib/logger";
import { runsWorkers } from "@/lib/surface";
import { signalWork } from "@/lib/work-signal";

import { emailDedupeKey, isEmailTypeEnabled } from "./notifications.rules";
import type { CustomerEmailType } from "./notifications.types";

/**
 * Queues customer emails (transactional outbox). Called by the order, payment, shipping, return and
 * invoice services INSIDE their transactions: the email row commits or rolls back together with the
 * change it is about. Sending happens right after the response (`after`), never inside the request, so
 * a slow or broken mail server can never delay or fail an order action.
 */

export interface QueueOrderEmailInput {
  type: CustomerEmailType;
  orderId: string;
  /** Ids that make this event unique besides the order (e.g. the payment id); see `emailDedupeKey`. */
  keyParts?: (string | number)[];
  /** Records the email is about, for rendering: { paymentId, refundId, returnId, invoiceId, shipmentId }. */
  payload?: Record<string, string>;
}

/**
 * Adds one email to the outbox unless email is not set up, this kind is switched off, the order has no
 * email address, or the same event was already queued. Never throws for those cases.
 */
export async function queueOrderEmail(tx: Tx, input: QueueOrderEmailInput): Promise<void> {
  if (!isEmailConfigured()) return;
  const [settings] = await tx.$queryRaw<{ email_notifications: unknown }[]>`
    SELECT email_notifications FROM business_settings WHERE id = 1`;
  if (!isEmailTypeEnabled(input.type, settings?.email_notifications ?? {})) return;

  const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { customerEmail: true } });
  const toEmail = order?.customerEmail?.trim();
  if (!toEmail) return;

  const queued = await tx.emailMessage.createMany({
    data: [
      {
        type: input.type,
        orderId: input.orderId,
        toEmail,
        payload: input.payload ?? {},
        dedupeKey: emailDedupeKey(input.type, input.orderId, ...(input.keyParts ?? [])),
      },
    ],
    skipDuplicates: true,
  });
  // Wakes the admin app's sender when the transaction commits (the shop app sends nothing itself).
  if (queued.count > 0) await signalWork(tx, "email");
  scheduleEmailDispatch();
}

type DispatchHook = () => Promise<unknown>;

const hooks = globalThis as unknown as { __emailDispatchHook?: DispatchHook };

/** Registered by the dispatcher (avoids an import cycle between queue and dispatcher). */
export function registerEmailDispatchHook(hook: DispatchHook): void {
  hooks.__emailDispatchHook = hook;
}

/**
 * Asks for the outbox to be sent right after the current response. Outside a request (tests, scripts)
 * `after` is unavailable: the background sender picks the email up on its next round instead. The shop
 * app never sends (it has no mail password): the signal sent with the queued row wakes the admin app.
 */
export function scheduleEmailDispatch(): void {
  const hook = hooks.__emailDispatchHook;
  if (!hook || !runsWorkers(getEnv().APP_SURFACE)) return;
  try {
    after(() => hook().catch((error: unknown) => logger.error("email dispatch failed", { error })));
  } catch {
    // Not inside a request scope.
  }
}
