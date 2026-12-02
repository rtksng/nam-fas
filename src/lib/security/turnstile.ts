import "server-only";

import { z } from "zod";

import { getEnv } from "@/config/env";
import { logger } from "@/lib/logger";

/**
 * Cloudflare Turnstile (security plan 3.2, "a bot check"): the website's pages put the widget's token in
 * the `x-captcha-response` header, and this asks Cloudflare whether a person solved it. Sign-in codes get
 * the same check from Better Auth's captcha plugin; this one guards placing a cash on delivery order. Off
 * (always true) while TURNSTILE_SECRET_KEY is empty, which production does not allow on the shop app.
 */

export const TURNSTILE_HEADER = "x-captcha-response";
const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TIMEOUT_MS = 8_000;

const answerSchema = z.object({ success: z.boolean(), "error-codes": z.array(z.string()).optional() });

export function isTurnstileOn(): boolean {
  return Boolean(getEnv().TURNSTILE_SECRET_KEY);
}

/** True when Cloudflare says a person solved the widget (or the check is off). */
export async function verifyTurnstile(token: string | null | undefined, remoteIp: string | null): Promise<boolean> {
  const secret = getEnv().TURNSTILE_SECRET_KEY;
  if (!secret) return true;
  const response = token?.trim();
  if (!response || response.length > 2048) return false;
  const form = new URLSearchParams({ secret, response });
  if (remoteIp) form.set("remoteip", remoteIp);
  try {
    const answer = await fetch(SITEVERIFY_URL, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
      redirect: "error",
    });
    const parsed = answerSchema.safeParse(await answer.json().catch(() => null));
    if (!parsed.success) {
      logger.warn("turnstile answer not understood", { status: answer.status });
      return false;
    }
    if (!parsed.data.success) logger.info("turnstile check failed", { codes: parsed.data["error-codes"] ?? [] });
    return parsed.data.success;
  } catch (error) {
    logger.warn("turnstile could not be reached", { error });
    return false;
  }
}
