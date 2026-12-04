import "server-only";

import { randomUUID } from "node:crypto";

import { BASE_ERROR_CODES, betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { captcha } from "better-auth/plugins/captcha";
import { emailOTP } from "better-auth/plugins/email-otp";
import { z } from "zod";

import { getEnv } from "@/config/env";
import { db } from "@/lib/db";
import { isEmailConfigured } from "@/lib/email/mailer";
import { logger } from "@/lib/logger";
import { consumeDbRateLimit } from "@/lib/rate-limit";
import { ipRateLimitKey } from "@/lib/security/request";
import { signalWork } from "@/lib/work-signal";
import { scheduleEmailDispatch } from "@/modules/notifications/notifications.queue";
import { CUSTOMER_CODE_VALID_MINUTES, type CustomerCodePurpose } from "@/modules/notifications/notifications.types";

import { CODE_LIMITS, CUSTOMER_AUTH_BASE_PATH, CUSTOMER_CLIENT_IP_HEADER } from "./customer-accounts.rules";
import { followAccountEmail } from "./customer-accounts.service";

/**
 * Website customer sign-in with Better Auth (storefront plan section 5; security plan 3.6), on the shop
 * app at `/api/customer/auth/*`:
 *
 * - its own secret (`BETTER_AUTH_SECRET`), tables (`customer_*`), cookies (`saree-customer.*`, host-only,
 *   HttpOnly, SameSite=Lax, Secure on https) and rate limiter (database store, shared by every copy of
 *   the shop app); nothing is shared with the admin's Auth.js;
 * - sign-in with Google (when its keys are set) or a 6-digit email code: stored hashed, valid 5 minutes,
 *   3 tries, at most one a minute and ten a day per address, with a share of the whole shop's codes kept
 *   for existing accounts (limitCodes). The shop app never sends email: the code is queued in the outbox
 *   and the admin app sends it within seconds (and wipes it once sent);
 * - a new email needs a code to the current address and one to the new address;
 * - Cloudflare Turnstile checks for a person before a code is sent or a Google sign-in starts (when its
 *   secret is set; required in production);
 * - sessions last 7 days and renew daily while used; the cookie cache stays off, so a revoked session
 *   stops working at once; no telemetry.
 *
 * Accounts link to the shop's customers in our own code (customer-accounts.service.ts), not in Better
 * Auth's hooks.
 */

const DAY_SECONDS = 24 * 60 * 60;

/**
 * The paths (inside the base path) that send a code: the body field holding the address, and whether
 * the minute between two codes applies. An email change needs a fresh code from the current address
 * each time (itself at most one a minute), so a mistyped current code must not also make them wait.
 */
const CODE_PATHS: Record<string, { field: "email" | "newEmail"; minuteApart: boolean }> = {
  "/email-otp/send-verification-otp": { field: "email", minuteApart: true },
  "/email-otp/request-email-change": { field: "newEmail", minuteApart: false },
};

/**
 * Better Auth's endpoints the website never uses (security review, 30 Nov 2026): passwords and their
 * resets (codes for them would be issued but never sent, and a guessed one would mark an email as
 * verified), linking other sign-ins, account changes the shop does through its own API. Used: sign-in by
 * code or Google, the session, signing out (everywhere) and the email change by codes.
 */
const UNUSED_PATHS = [
  "/account-info",
  "/change-email",
  "/change-password",
  "/delete-user",
  "/delete-user/callback",
  "/email-otp/check-verification-otp",
  "/email-otp/request-password-reset",
  "/email-otp/reset-password",
  "/email-otp/verify-email",
  "/forget-password/email-otp",
  "/get-access-token",
  "/link-social",
  "/list-accounts",
  "/list-sessions",
  "/refresh-token",
  "/request-password-reset",
  "/reset-password",
  "/revoke-other-sessions",
  "/revoke-session",
  "/send-verification-email",
  "/sign-in/email",
  "/sign-up/email",
  "/unlink-account",
  "/update-session",
  "/update-user",
  "/verify-email",
  "/verify-password",
] as const;

/** Better Auth's own rule for an address (on the lower-cased address, as it checks it). */
const EMAIL_RULE = z.email();

/** The one answer whenever codes are paused: a limit for the whole shop was reached, or email is not set up. */
function codesPaused(): APIError {
  return new APIError("SERVICE_UNAVAILABLE", {
    message: "Sign-in codes cannot be sent right now. Please try again later.",
  });
}

/**
 * At most one code a minute and ten a day to an address, and fifty a day from one network (on top of
 * Better Auth's own limit per address and path). The same answer whether or not an account exists.
 *
 * Then the whole shop's codes (CODE_LIMITS.allPerHour and allPerDay): they share the mail account with
 * order emails, which must keep going out. A code to an address without an account first counts against
 * the new addresses' share (newAddressesPerHour and newAddressesPerDay), and only if that allows it
 * against the whole shop's; a code to an existing account counts only against the whole shop's. So
 * someone who pays a bot-check-solving service and asks from many networks for made-up addresses can use
 * up that share, but never the rest, which stays for existing customers.
 *
 * The trade-off: while the new addresses' share is used up (which only happens during such an attack), a
 * stranger can tell whether an address has an account, as a new one is refused and an existing one gets
 * its code. At all other times both get the same answer.
 */
async function limitCodes(
  email: string,
  ip: string | null,
  minuteApart: boolean,
  hasAccount: () => Promise<boolean>,
): Promise<void> {
  const tooMany = () =>
    new APIError("TOO_MANY_REQUESTS", { message: "Too many codes asked for. Please wait a minute and try again." });
  // The minute first, alone: asking again too soon must not use up the address's day (a stranger could
  // otherwise spend it for them in ten tries).
  if (minuteApart) {
    const minute = await consumeDbRateLimit(`customer-code:email:${email}`, 1, CODE_LIMITS.resendWaitSeconds);
    if (!minute.allowed) throw tooMany();
  }
  const results = await Promise.all([
    consumeDbRateLimit(`customer-code:email-day:${email}`, CODE_LIMITS.perAddressPerDay, DAY_SECONDS),
    ...(ip
      ? [consumeDbRateLimit(`customer-code:ip-day:${ipRateLimitKey(ip)}`, CODE_LIMITS.perNetworkPerDay, DAY_SECONDS)]
      : []),
  ]);
  if (results.some((result) => !result.allowed)) throw tooMany();
  // The new addresses' share before the whole shop's: a code it refuses must not count there.
  if (!(await hasAccount())) {
    const [newHour, newDay] = await Promise.all([
      consumeDbRateLimit("customer-code:new-hour", CODE_LIMITS.newAddressesPerHour, 60 * 60),
      consumeDbRateLimit("customer-code:new-day", CODE_LIMITS.newAddressesPerDay, DAY_SECONDS),
    ]);
    if (!newHour.allowed || !newDay.allowed) {
      logger.warn("customer sign-in codes to new addresses paused: their share of the shop-wide limit is used up", {
        hour: newHour.count,
        day: newDay.count,
      });
      throw codesPaused();
    }
  }
  // The whole shop's codes, last: they share the mail account with order emails, which must keep going.
  const [hour, day] = await Promise.all([
    consumeDbRateLimit("customer-code:all-hour", CODE_LIMITS.allPerHour, 60 * 60),
    consumeDbRateLimit("customer-code:all-day", CODE_LIMITS.allPerDay, DAY_SECONDS),
  ]);
  if (!hour.allowed || !day.allowed) {
    logger.warn("customer sign-in codes paused: the shop-wide limit was reached", { hour: hour.count, day: day.count });
    throw codesPaused();
  }
}

function codesUnavailable(): APIError {
  logger.error("a customer code cannot be queued: email is not set up (SMTP_HOST, EMAIL_FROM)");
  return codesPaused();
}

/** Queues a customer's code in the outbox; the admin app sends it (the shop app has no mail password). */
export async function queueCustomerCode(email: string, code: string, purpose: CustomerCodePurpose): Promise<void> {
  if (!isEmailConfigured()) throw codesUnavailable();
  await db.emailMessage.createMany({
    data: [
      {
        type: "CUSTOMER_CODE",
        toEmail: email,
        payload: { code, purpose },
        dedupeKey: `CUSTOMER_CODE:${randomUUID()}`,
      },
    ],
  });
  await signalWork(db, "email");
  scheduleEmailDispatch();
}

function createCustomerAuth() {
  const env = getEnv();
  const baseURL = env.STORE_URL ?? env.APP_URL ?? "http://localhost:3000";
  const google =
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? {
          google: {
            clientId: env.GOOGLE_CLIENT_ID,
            clientSecret: env.GOOGLE_CLIENT_SECRET,
            prompt: "select_account" as const,
          },
        }
      : {};
  return betterAuth({
    appName: "saree-shop",
    baseURL,
    basePath: CUSTOMER_AUTH_BASE_PATH,
    secret: env.BETTER_AUTH_SECRET,
    database: prismaAdapter(db, { provider: "postgresql", transaction: false }),
    telemetry: { enabled: false },
    trustedOrigins: [new URL(baseURL).origin],
    emailAndPassword: { enabled: false },
    user: {
      modelName: "customerUser",
      additionalFields: { customerId: { type: "string", required: false, input: false } },
    },
    session: {
      modelName: "customerSession",
      expiresIn: 7 * DAY_SECONDS,
      updateAge: DAY_SECONDS,
      cookieCache: { enabled: false },
    },
    account: { modelName: "customerAccount", encryptOAuthTokens: true },
    verification: { modelName: "customerVerification" },
    rateLimit: { enabled: true, storage: "database", modelName: "customerRateLimit", window: 60, max: 100 },
    socialProviders: google,
    advanced: {
      cookiePrefix: "saree-customer",
      useSecureCookies: baseURL.startsWith("https://"),
      database: { generateId: false },
      // Set by our route from the trusted-proxy rules (getClientIp), replacing anything the client sent.
      ipAddress: { ipAddressHeaders: [CUSTOMER_CLIENT_IP_HEADER] },
    },
    databaseHooks: {
      user: {
        create: {
          // Lower-cased addresses only (a CHECK in the database); names fit the column.
          before: async (user) => ({
            data: { ...user, email: user.email.toLowerCase(), name: (user.name ?? "").slice(0, 200) },
          }),
        },
        update: {
          // A new email (confirmed with codes) moves to the linked customer at once.
          after: async (user) => {
            const customerId = (user as { customerId?: string | null }).customerId;
            if (customerId && user.email) await followAccountEmail(customerId, user.email);
          },
        },
      },
    },
    // Every endpoint the website does not use is off (passwords, links, account changes it does itself).
    disabledPaths: [...UNUSED_PATHS],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const codePath = CODE_PATHS[ctx.path];
        if (!codePath) return;
        const body = (ctx.body as Record<string, unknown> | undefined) ?? {};
        // Codes are emailed for signing in, and (to a signed-in customer's own address) before an email
        // change: any other kind would be counted against the address for nothing.
        if (ctx.path === "/email-otp/send-verification-otp" && body.type !== "sign-in") {
          const session = body.type === "email-verification" ? await getSessionFromCtx(ctx) : null;
          const own =
            session !== null &&
            typeof body.email === "string" &&
            body.email.trim().toLowerCase() === session.user.email.toLowerCase();
          if (!own) throw new APIError("BAD_REQUEST", { message: "Only sign-in codes can be asked for." });
        }
        // An email change belongs to a signed-in customer: nobody else spends the new address's codes.
        if (ctx.path === "/email-otp/request-email-change" && !(await getSessionFromCtx(ctx))) {
          throw new APIError("UNAUTHORIZED", { message: "Please sign in to continue." });
        }
        const email = body[codePath.field];
        if (typeof email !== "string") return;
        // Better Auth checks the address only after this hook: checked here first, with its own rule and
        // answer, junk is refused before anything is counted (it would otherwise use up the shop's codes).
        const address = email.toLowerCase();
        if (!EMAIL_RULE.safeParse(address).success) throw APIError.from("BAD_REQUEST", BASE_ERROR_CODES.INVALID_EMAIL);
        // Said here, before anything is counted: a failed send inside Better Auth is only logged (answer 200).
        if (!isEmailConfigured()) throw codesUnavailable();
        await limitCodes(
          address,
          ctx.request?.headers.get(CUSTOMER_CLIENT_IP_HEADER) ?? null,
          codePath.minuteApart,
          async () => (await ctx.context.internalAdapter.findUserByEmail(address)) !== null,
        );
      }),
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: CUSTOMER_CODE_VALID_MINUTES * 60,
        allowedAttempts: 3,
        storeOTP: "hashed",
        // A new email needs a code to the current address too, so a stolen session cannot move the account.
        changeEmail: { enabled: true, verifyCurrentEmail: true },
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type === "forget-password") return; // no passwords on this shop
          await queueCustomerCode(email.toLowerCase(), otp, type);
        },
      }),
      ...(env.TURNSTILE_SECRET_KEY
        ? [
            captcha({
              provider: "cloudflare-turnstile",
              secretKey: env.TURNSTILE_SECRET_KEY,
              endpoints: Object.keys(CODE_PATHS).concat("/sign-in/social"),
            }),
          ]
        : []),
    ],
    logger: {
      level: "error",
      log: (level, message, ...details) => {
        const error = details.find((detail) => detail instanceof Error) ?? details[0];
        if (level === "error") logger.error(`customer sign-in: ${message}`, error === undefined ? {} : { error });
        else logger.warn(`customer sign-in: ${message}`, error === undefined ? {} : { error });
      },
    },
  });
}

export type CustomerAuth = ReturnType<typeof createCustomerAuth>;

const holder = globalThis as unknown as { __customerAuth?: CustomerAuth };

/** The Better Auth instance (made on first use, so a build or an admin app never needs its secret). */
export function customerAuth(): CustomerAuth {
  holder.__customerAuth ??= createCustomerAuth();
  return holder.__customerAuth;
}

/** Tests: forget the instance (after changing the environment). */
export function resetCustomerAuthForTesting(): void {
  holder.__customerAuth = undefined;
}
