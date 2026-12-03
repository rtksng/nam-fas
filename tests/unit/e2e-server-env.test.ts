import { describe, expect, it } from "vitest";

import { e2eServerEnv } from "../e2e/support/env";

describe("the e2e server's environment", () => {
  it("never carries the real email account, Razorpay keys or the database owner's password from .env", () => {
    // Next.js also loads .env, but values set here win: the server under test must never send an email.
    process.env.E2E_DATABASE_URL ??= "postgresql://saree_app:x@localhost:5433/saree_e2e?schema=public";
    const env = e2eServerEnv();
    for (const key of [
      "SMTP_HOST",
      "SMTP_USER",
      "SMTP_PASSWORD",
      "EMAIL_FROM",
      "BREVO_API_KEY",
      "MIGRATION_DATABASE_URL",
      "BACKUP_DATABASE_URL",
      "STORE_DATABASE_URL",
      "STORE_URL",
      "RAZORPAY_KEY_ID",
      "RAZORPAY_KEY_SECRET",
      "RAZORPAY_WEBHOOK_SECRET",
      "BETTER_AUTH_SECRET",
      "GOOGLE_CLIENT_SECRET",
      "TURNSTILE_SECRET_KEY",
    ]) {
      expect(env[key], key).toBe("");
    }
    expect(env.DATABASE_URL).toMatch(/e2e/);
    expect(env.APP_SURFACE).toBe("all");
  });
});
