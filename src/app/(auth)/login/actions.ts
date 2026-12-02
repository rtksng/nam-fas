"use server";

import { AuthError } from "next-auth";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import { PASSWORD_POLICY } from "@/config/constants";
import { signIn } from "@/lib/auth";
import {
  LOGIN_CHALLENGE_COOKIE,
  LOGIN_CHALLENGE_COOKIE_REF,
  loginChallengeCookieOptions,
} from "@/lib/auth/login-challenge";
import {
  createLoginDeviceToken,
  LOGIN_DEVICE_COOKIE,
  loginDeviceCookieOptions,
  verifyLoginDeviceToken,
} from "@/lib/auth/login-device";
import { ValidationError } from "@/lib/errors";
import { resolveCallbackUrl } from "@/lib/http/callback-url";
import { logger } from "@/lib/logger";
import { getClientIp, getUserAgent, newRequestId } from "@/lib/security/request";
import { loginSchema } from "@/modules/auth/auth.schemas";
import {
  beginAdminLogin,
  cancelLoginChallenge,
  completeAdminTwoFactor,
  InvalidCredentialsError,
  InvalidTwoFactorCodeError,
  LoginChallengeExpiredError,
  LoginRateLimitedError,
  type LoginStart,
  TWO_FACTOR_LIMITS,
  TwoFactorRateLimitedError,
} from "@/modules/auth/auth.service";
import { parseSecondFactorCode } from "@/modules/auth/second-factor";

export type LoginStep = "password" | "code";

export interface LoginFormState {
  /** Which part of the sign-in the page shows: email and password, or the two-step code. */
  step: LoginStep;
  /** Message for the error alert, or null. */
  error: string | null;
  /** Echo of the submitted email so the field keeps its value (also after "Start again"). */
  email: string;
}

const UNAVAILABLE = "We couldn't sign you in right now. Please try again in a moment.";

function waitMinutes(error: { details?: unknown }): number {
  const seconds = (error.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds ?? 60;
  return Math.max(1, Math.ceil(seconds / 60));
}

function wrongCodeMessage(code: string, attemptsLeft: number): string {
  const hint =
    parseSecondFactorCode(code)?.kind === "RECOVERY_CODE"
      ? "Check it against your saved list: each recovery code works only once."
      : "Type the code the app shows now.";
  const left = attemptsLeft <= 2 ? ` ${attemptsLeft === 1 ? "1 try" : `${attemptsLeft} tries`} left.` : "";
  return `That code is not right. ${hint}${left}`;
}

/**
 * The sign-in page's form. `intent` picks the step:
 * - "password": checks the email and password (`beginAdminLogin`); with two-step sign-in on, keeps the
 *   second-step token in an HttpOnly cookie and asks for the code;
 * - "code": checks the app or recovery code (`completeAdminTwoFactor`);
 * - "restart": forgets a half-done sign-in.
 * Every check runs here; Auth.js only turns the resulting single-use ticket into a session. Expected
 * failures are returned as state for `useActionState`; on success the browser is redirected (outside any
 * try) to the sanitised callback URL — only "/admin…" paths are ever followed.
 */
export async function loginAction(previous: LoginFormState, formData: FormData): Promise<LoginFormState> {
  const intent = formData.get("intent");
  const callbackUrl = resolveCallbackUrl(formData.get("callbackUrl"));
  // The previous state comes back from the browser: only its email is used, and only to refill the field.
  const previousEmail = typeof previous?.email === "string" ? previous.email.slice(0, 254) : "";
  const jar = await cookies();
  const requestHeaders = await headers();
  const from = {
    ipAddress: getClientIp(requestHeaders),
    userAgent: getUserAgent(requestHeaders),
    requestId: newRequestId(requestHeaders),
  };

  if (intent === "restart") {
    await cancelLoginChallenge(jar.get(LOGIN_CHALLENGE_COOKIE)?.value).catch(() => undefined);
    jar.delete(LOGIN_CHALLENGE_COOKIE_REF);
    return { step: "password", error: null, email: previousEmail };
  }

  if (intent === "code") {
    const code = String(formData.get("code") ?? "").slice(0, 64);
    const email = previousEmail;
    if (!code.trim()) return { step: "code", error: "Enter the code.", email };
    let ticket: string;
    try {
      ({ ticket } = await completeAdminTwoFactor({
        challenge: jar.get(LOGIN_CHALLENGE_COOKIE)?.value ?? "",
        code,
        ...from,
      }));
    } catch (error) {
      if (error instanceof LoginChallengeExpiredError) {
        jar.delete(LOGIN_CHALLENGE_COOKIE_REF);
        return { step: "password", error: error.message, email };
      }
      if (error instanceof InvalidTwoFactorCodeError) {
        return { step: "code", error: wrongCodeMessage(code, error.attemptsLeft), email };
      }
      if (error instanceof TwoFactorRateLimitedError) {
        const minutes = waitMinutes(error);
        return {
          step: "code",
          error: `Too many wrong codes. Please wait ${minutes} minute${minutes === 1 ? "" : "s"} and try again.`,
          email,
        };
      }
      if (error instanceof ValidationError) return { step: "code", error: error.message, email };
      logger.error("two-step sign-in failed unexpectedly", { requestId: from.requestId, error });
      return { step: "code", error: UNAVAILABLE, email };
    }
    jar.delete(LOGIN_CHALLENGE_COOKIE_REF);
    return finishSignIn(ticket, callbackUrl, email);
  }

  const email = String(formData.get("email") ?? "")
    .trim()
    .slice(0, 254);
  const password = String(formData.get("password") ?? "").slice(0, PASSWORD_POLICY.maxLength + 1);
  if (!email || !password) {
    return { step: "password", error: "Enter your email address and password.", email };
  }
  const parsed = loginSchema.safeParse({ email, password });
  if (!parsed.success) return { step: "password", error: "Invalid email or password.", email };

  let started: LoginStart;
  try {
    started = await beginAdminLogin({
      email: parsed.data.email,
      password: parsed.data.password,
      // A known device has its own attempt counters (see @/lib/auth/login-device).
      deviceId: verifyLoginDeviceToken(jar.get(LOGIN_DEVICE_COOKIE)?.value),
      ...from,
    });
  } catch (error) {
    if (error instanceof LoginRateLimitedError) {
      return { step: "password", error: "Too many attempts. Please wait a few minutes and try again.", email };
    }
    if (error instanceof InvalidCredentialsError)
      return { step: "password", error: "Invalid email or password.", email };
    logger.error("sign-in failed unexpectedly", { requestId: from.requestId, error });
    return { step: "password", error: UNAVAILABLE, email };
  }

  if (started.status === "two_factor") {
    jar.set(LOGIN_CHALLENGE_COOKIE, started.challenge, loginChallengeCookieOptions(TWO_FACTOR_LIMITS.challengeSeconds));
    return { step: "code", error: null, email };
  }
  return finishSignIn(started.ticket, callbackUrl, email);
}

/** Turns a login ticket into the Auth.js session, remembers this browser and leaves the sign-in page. */
async function finishSignIn(ticket: string, callbackUrl: string, email: string): Promise<LoginFormState> {
  try {
    await signIn("credentials", { ticket, redirect: false });
  } catch (error) {
    if (error instanceof AuthError) {
      logger.error("a fresh login ticket was refused", { error });
      return { step: "password", error: UNAVAILABLE, email };
    }
    throw error;
  }

  // Remember this browser as a known device: its sign-in attempts get their own counter, so failed
  // attempts by anyone else can never lock the owner out of it (see @/lib/auth/login-device).
  const jar = await cookies();
  const knownDevice = verifyLoginDeviceToken(jar.get(LOGIN_DEVICE_COOKIE)?.value);
  jar.set(LOGIN_DEVICE_COOKIE, createLoginDeviceToken(knownDevice ?? undefined).token, loginDeviceCookieOptions());

  redirect(callbackUrl);
}
