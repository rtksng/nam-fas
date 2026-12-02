import "server-only";

import { randomUUID } from "node:crypto";

import { db, type Db } from "@/lib/db";
import { isEmailConfigured } from "@/lib/email/mailer";
import { logger } from "@/lib/logger";
import { signalWork } from "@/lib/work-signal";
import { scheduleEmailDispatch } from "@/modules/notifications/notifications.queue";

import { describeDevice, securityAlertDedupeKey } from "./security-alerts.rules";
import type {
  PaymentProblem,
  SecurityAlert,
  SecurityAlertKind,
  SecurityAlertPlace,
  SecurityAlertSignInMethod,
} from "./security-alerts.types";

/**
 * Queues security alerts to the admin's own email address, through the customer-email outbox: the row
 * is written in the caller's transaction where there is one (an alert exists exactly when the change
 * it reports was saved), and sent right after the response, so no sign-in ever waits for the mail
 * server. Without email settings nothing is queued (as with customer emails).
 */

export interface SecurityAlertInput {
  kind: SecurityAlertKind;
  ipAddress?: string | null;
  userAgent?: string | null;
  method?: SecurityAlertSignInMethod;
  recoveryCodesLeft?: number;
  where?: SecurityAlertPlace;
  /** Payment alerts. */
  orderNumber?: string;
  amount?: number;
  problem?: PaymentProblem;
  detail?: string;
  /** Reconciliation alerts. */
  day?: string;
  count?: number;
  lines?: string[];
  /** Makes the alert unique (e.g. the new session's id); a random id when omitted. */
  eventId?: string;
}

/** Adds an alert to the outbox (inside the caller's transaction when `client` is one). */
export async function queueSecurityAlert(client: Db, input: SecurityAlertInput, now: Date = new Date()): Promise<void> {
  if (!isEmailConfigured()) return;
  const admin = await client.admin.findFirst({ select: { email: true } });
  if (!admin) return;
  const alert: SecurityAlert = {
    kind: input.kind,
    at: now.toISOString(),
    ip: input.ipAddress?.slice(0, 64) ?? null,
    device: describeDevice(input.userAgent),
    method: input.method ?? null,
    recoveryCodesLeft: input.recoveryCodesLeft ?? null,
    where: input.where ?? null,
    orderNumber: input.orderNumber?.slice(0, 30) ?? null,
    amount: input.amount ?? null,
    problem: input.problem ?? null,
    detail: input.detail?.slice(0, 300) ?? null,
    day: input.day ?? null,
    count: input.count ?? null,
    lines: input.lines?.slice(0, 20).map((line) => line.slice(0, 300)) ?? null,
  };
  const queued = await client.emailMessage.createMany({
    data: [
      {
        type: "SECURITY_ALERT",
        toEmail: admin.email,
        payload: { ...alert },
        dedupeKey: securityAlertDedupeKey(input.kind, input.eventId ?? randomUUID(), now),
      },
    ],
    skipDuplicates: true,
  });
  if (queued.count > 0) await signalWork(client, "email");
  scheduleEmailDispatch();
}

/** For alerts outside a transaction (failed attempts): never throws, never delays the response. */
export async function queueSecurityAlertSafely(input: SecurityAlertInput): Promise<void> {
  try {
    await queueSecurityAlert(db, input);
  } catch (error) {
    logger.error("security alert could not be queued", { kind: input.kind, error });
  }
}
