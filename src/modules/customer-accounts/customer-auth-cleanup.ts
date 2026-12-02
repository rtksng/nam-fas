import "server-only";

import { getEnv } from "@/config/env";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";

/**
 * Data retention for website sign-in (security plan 3.3, "Delete OTP codes and expired sessions"): the
 * admin app removes expired customer sessions, expired codes and day-old rate-limit counters every hour,
 * and the outbox's record of code emails (an address and when) after 30 days. Uses the database only,
 * so the admin app never loads the customers' sign-in library.
 */

const DAY_MS = 24 * 60 * 60_000;
const INTERVAL_MS = 60 * 60_000;
/** How long the email log keeps a sign-in code email (the code itself is wiped once it is sent). */
export const CODE_EMAIL_KEEP_DAYS = 30;

export async function removeExpiredCustomerAuthRows(
  now: Date = new Date(),
): Promise<{ sessions: number; codes: number; rateLimits: number; codeEmails: number }> {
  const [sessions, codes, rateLimits, codeEmails] = await Promise.all([
    db.customerSession.deleteMany({ where: { expiresAt: { lt: now } } }),
    db.customerVerification.deleteMany({ where: { expiresAt: { lt: now } } }),
    db.customerRateLimit.deleteMany({ where: { lastRequest: { lt: BigInt(now.getTime() - DAY_MS) } } }),
    db.emailMessage.deleteMany({
      where: {
        type: "CUSTOMER_CODE",
        status: { not: "SENDING" },
        createdAt: { lt: new Date(now.getTime() - CODE_EMAIL_KEEP_DAYS * DAY_MS) },
      },
    }),
  ]);
  const removed = {
    sessions: sessions.count,
    codes: codes.count,
    rateLimits: rateLimits.count,
    codeEmails: codeEmails.count,
  };
  if (removed.sessions + removed.codes + removed.rateLimits + removed.codeEmails > 0)
    logger.info("expired customer sign-in rows removed", removed);
  return removed;
}

const state = globalThis as unknown as { __customerAuthCleanup?: ReturnType<typeof setInterval> };

/** Starts the hourly clean-up once per process (the admin app; not in tests). */
export function startCustomerAuthCleanup(): void {
  if (state.__customerAuthCleanup || getEnv().NODE_ENV === "test") return;
  state.__customerAuthCleanup = setInterval(
    () =>
      void removeExpiredCustomerAuthRows().catch((error: unknown) =>
        logger.warn("expired customer sign-in rows could not be removed", { error }),
      ),
    INTERVAL_MS,
  );
  state.__customerAuthCleanup.unref?.();
}
