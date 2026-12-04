import "server-only";

import { getEnv } from "@/config/env";
import type { Prisma } from "@/generated/prisma/client";
import { db, withTransaction } from "@/lib/db";
import { EmailSendError, type EmailTransport, getEmailTransport, isEmailConfigured } from "@/lib/email/mailer";
import { logger } from "@/lib/logger";
import { onWorkSignal } from "@/lib/work-signal";
import { queueSecurityAlertSafely } from "@/modules/security-alerts/security-alerts.service";

import { EmailDataMissingError, loadEmail, parseCustomerCode } from "./notifications.context";
import { registerEmailDispatchHook } from "./notifications.queue";
import {
  CODE_EMAIL_SEND_LIMITS,
  EMAIL_CLAIM_LEASE_MS,
  nextRetryDelayMs,
  supersededReason,
} from "./notifications.rules";
import { renderCustomerEmail } from "./notifications.templates";
import { CUSTOMER_CODE_VALID_MINUTES } from "./notifications.types";

/** A code email's payload without the code: only what it was for stays, for the log. */
function codePurposeOnly(payload: unknown): Prisma.InputJsonValue {
  const purpose = parseCustomerCode(payload)?.purpose;
  return purpose ? { purpose } : {};
}

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Why a code email must be held back (CODE_EMAIL_SEND_LIMITS), or null. Past a limit the owner gets an
 * alert (at most one an hour): the shop app's own limits never let this many through.
 */
async function codeEmailHeldReason(toEmail: string): Promise<string | null> {
  const now = Date.now();
  // One read of the last day's sent codes (the partial index email_messages_sent_codes_idx holds exactly
  // these). The address is compared exactly, case aside: never as a LIKE pattern, where "_" would match
  // any character and count other people's codes.
  const rows = await db.$queryRaw<{ hour: number; day: number; recipient: number }[]>`
    SELECT count(*) FILTER (WHERE sent_at >= ${new Date(now - HOUR_MS).toISOString()}::timestamptz)::int AS hour,
           count(*)::int AS day,
           count(*) FILTER (WHERE lower(to_email) = lower(${toEmail}))::int AS recipient
      FROM email_messages
     WHERE type = 'CUSTOMER_CODE' AND status = 'SENT'
       AND sent_at >= ${new Date(now - DAY_MS).toISOString()}::timestamptz`;
  const { hour = 0, day = 0, recipient = 0 } = rows[0] ?? {};
  let reason: string | null = null;
  if (hour >= CODE_EMAIL_SEND_LIMITS.allPerHour || day >= CODE_EMAIL_SEND_LIMITS.allPerDay) {
    reason = "Held back: more sign-in codes were asked for than the website ever lets through.";
  } else if (recipient >= CODE_EMAIL_SEND_LIMITS.perRecipientPerDay) {
    reason = "Held back: this address already got the most sign-in codes the website allows in a day.";
  }
  if (reason) {
    logger.warn("customer code email held back: the sender's limit was reached", { hour, day, recipient });
    await queueSecurityAlertSafely({ kind: "CODE_EMAILS_HELD", count: Math.max(hour, recipient) });
  }
  return reason;
}

/**
 * Sends the email outbox.
 *
 * - Right after a request that queued emails, `requestEmailDispatch` runs (via `after`), so customers
 *   get their email within seconds and nobody waits for the mail server.
 * - A light background loop (`startEmailWorker`, started once per server process from
 *   instrumentation.ts) retries failed emails on schedule and picks up anything missed, e.g. after a
 *   restart.
 * - Rows are claimed with `FOR UPDATE SKIP LOCKED` plus a lease, so any number of server processes can
 *   send at the same time without sending an email twice. Each process sends a few emails in parallel
 *   over a pooled SMTP connection.
 */

/** Emails claimed per round, and rounds per run (a run stops early when the outbox is empty). */
const BATCH_SIZE = 20;
const MAX_ROUNDS = 25;
/** Emails sent at the same time by one process (the SMTP pool keeps up to 3 connections open). */
const SEND_CONCURRENCY = 4;

export interface DispatchSummary {
  sent: number;
  retrying: number;
  failed: number;
  skipped: number;
}

/** Claims up to `limit` due emails (oldest first) for this sender. */
async function claimDueEmails(limit: number): Promise<string[]> {
  const leaseExpired = new Date(Date.now() - EMAIL_CLAIM_LEASE_MS);
  return withTransaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM email_messages
      WHERE (status = 'PENDING' AND next_attempt_at <= now())
         OR (status = 'SENDING' AND claimed_at < ${leaseExpired})
      ORDER BY created_at
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED`;
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    await tx.$executeRaw`
      UPDATE email_messages
      SET status = 'SENDING', claimed_at = now(), attempts = attempts + 1, updated_at = now()
      WHERE id = ANY(${ids}::uuid[])`;
    return ids;
  });
}

async function finish(
  id: string,
  data: {
    status: "SENT" | "FAILED" | "SKIPPED" | "PENDING";
    subject?: string;
    lastError?: string | null;
    providerMessageId?: string;
    nextAttemptAt?: Date;
    /** Replaces the payload (a customer's code is wiped once its email is done with). */
    payload?: Prisma.InputJsonValue;
  },
): Promise<void> {
  await db.emailMessage.update({
    where: { id },
    data: {
      status: data.status,
      claimedAt: null,
      ...(data.payload !== undefined ? { payload: data.payload } : {}),
      ...(data.subject !== undefined ? { subject: data.subject.slice(0, 300) } : {}),
      ...(data.lastError !== undefined ? { lastError: data.lastError?.slice(0, 500) ?? null } : {}),
      ...(data.providerMessageId !== undefined ? { providerMessageId: data.providerMessageId.slice(0, 255) } : {}),
      ...(data.nextAttemptAt ? { nextAttemptAt: data.nextAttemptAt } : {}),
      ...(data.status === "SENT" ? { sentAt: new Date() } : {}),
    },
  });
}

/** Renders and sends one claimed email, then records the outcome. Never throws. */
export async function deliverClaimedEmail(
  id: string,
  transport: EmailTransport,
  summary: DispatchSummary,
): Promise<void> {
  const message = await db.emailMessage.findUnique({
    where: { id },
    select: {
      id: true,
      type: true,
      orderId: true,
      payload: true,
      toEmail: true,
      attempts: true,
      status: true,
      requestedBy: true,
      createdAt: true,
    },
  });
  if (!message || message.status !== "SENDING") return;

  // A customer's code: kept in the outbox only until its email is done with, and useless once expired.
  const isCode = message.type === "CUSTOMER_CODE";
  const codeDone = isCode ? { payload: codePurposeOnly(message.payload) } : {};
  if (isCode && Date.now() - message.createdAt.getTime() > CUSTOMER_CODE_VALID_MINUTES * 60_000) {
    await finish(id, { status: "SKIPPED", lastError: "The code had expired before it could be sent.", ...codeDone });
    summary.skipped += 1;
    return;
  }
  const held = isCode ? await codeEmailHeldReason(message.toEmail) : null;
  if (held) {
    await finish(id, { status: "SKIPPED", lastError: held, ...codeDone });
    summary.skipped += 1;
    return;
  }

  let subject: string | undefined;
  try {
    const loaded = await loadEmail(message);
    // An email the admin asked to send again goes out even if the order has moved on since.
    const skip =
      loaded.skipReason ??
      (message.requestedBy
        ? null
        : supersededReason({
            type: message.type,
            orderStatus: loaded.orderStatus,
            shipmentStatus: loaded.shipmentStatus,
          }));
    const rendered = renderCustomerEmail(loaded.input);
    subject = rendered.subject;
    if (skip) {
      await finish(id, { status: "SKIPPED", subject, lastError: skip, ...codeDone });
      summary.skipped += 1;
      return;
    }
    const info = await transport.send({
      to: message.toEmail,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      replyTo: loaded.replyTo,
      attachments: loaded.attachments,
    });
    await finish(id, { status: "SENT", subject, lastError: null, providerMessageId: info.messageId, ...codeDone });
    summary.sent += 1;
  } catch (error) {
    const failure =
      error instanceof EmailSendError
        ? error
        : error instanceof EmailDataMissingError
          ? new EmailSendError(error.message, true)
          : new EmailSendError("The email could not be prepared (details are in the server log).", false, {
              cause: error,
            });
    // A test email reports its result to the admin straight away instead of retrying.
    const delay = failure.permanent || message.type === "TEST" ? null : nextRetryDelayMs(message.attempts);
    if (!(error instanceof EmailSendError) && !(error instanceof EmailDataMissingError)) {
      logger.error("customer email could not be prepared", { emailId: id, type: message.type, error });
    } else {
      logger.warn("customer email not sent", { emailId: id, type: message.type, reason: failure.message });
    }
    if (delay === null) {
      await finish(id, { status: "FAILED", subject, lastError: failure.message, ...codeDone });
      summary.failed += 1;
    } else {
      await finish(id, {
        status: "PENDING",
        subject,
        lastError: failure.message,
        nextAttemptAt: new Date(Date.now() + delay),
      });
      summary.retrying += 1;
    }
  }
}

/** Runs `worker` over `items` with at most `limit` in flight. */
async function runWithConcurrency<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      if (item !== undefined) await worker(item);
    }
  });
  await Promise.all(lanes);
}

/** Sends every email that is due now (oldest first). Safe to run in several processes at once. */
export async function dispatchDueEmails(): Promise<DispatchSummary> {
  const summary: DispatchSummary = { sent: 0, retrying: 0, failed: 0, skipped: 0 };
  const transport = getEmailTransport();
  if (!transport) return summary;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const ids = await claimDueEmails(BATCH_SIZE);
    if (ids.length === 0) break;
    await runWithConcurrency(ids, SEND_CONCURRENCY, (id) => deliverClaimedEmail(id, transport, summary));
    if (ids.length < BATCH_SIZE) break;
  }
  if (summary.sent + summary.failed + summary.retrying + summary.skipped > 0) {
    logger.info("customer emails processed", { ...summary });
  }
  return summary;
}

interface Runner {
  running: Promise<void> | null;
  again: boolean;
  timer: ReturnType<typeof setInterval> | null;
}

const runner: Runner = ((globalThis as unknown as { __emailRunner?: Runner }).__emailRunner ??= {
  running: null,
  again: false,
  timer: null,
});

/**
 * Starts a dispatch run, or joins the one already running (it then does one more round, so emails
 * queued meanwhile are not left waiting for the background loop).
 */
export function requestEmailDispatch(): Promise<void> {
  if (runner.running) {
    runner.again = true;
    return runner.running;
  }
  runner.running = (async () => {
    try {
      do {
        runner.again = false;
        await dispatchDueEmails();
      } while (runner.again);
    } catch (error) {
      logger.error("customer email dispatch failed", { error });
    } finally {
      runner.running = null;
    }
  })();
  return runner.running;
}

/** Starts the background sender once per process (not in tests, not without SMTP settings). */
export function startEmailWorker(): void {
  if (runner.timer || getEnv().NODE_ENV === "test" || !isEmailConfigured()) return;
  const intervalMs = getEnv().EMAIL_RETRY_INTERVAL_SECONDS * 1000;
  runner.timer = setInterval(() => void requestEmailDispatch(), intervalMs);
  runner.timer.unref?.();
  // Anything left from before a restart goes out shortly after start-up.
  setTimeout(() => void requestEmailDispatch(), 5_000).unref?.();
  logger.info("customer email sender started", { retryIntervalSeconds: intervalMs / 1000 });
}

registerEmailDispatchHook(requestEmailDispatch);
onWorkSignal("email", requestEmailDispatch);
