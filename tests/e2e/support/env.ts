import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { databaseName, ownerUrlFor } from "../../helpers/database-urls";

export const E2E_PORT = 3100;
export const ROOT = path.resolve(import.meta.dirname, "../../..");
export const CREDENTIALS_FILE = path.join(ROOT, ".local", "e2e-admin.json");

/**
 * The e2e server's ADMIN_TOTP_KEY (production mode requires one): a fixed test-only key, 32 bytes in
 * base64url. It only ever encrypts the two-step secrets of the throwaway e2e administrator.
 */
const E2E_ADMIN_TOTP_KEY = createHash("sha256").update("saree-shop e2e admin-totp-key (test only)").digest("base64url");

function readDotEnv(): Record<string, string> {
  const file = path.join(ROOT, ".env");
  if (!existsSync(file)) return {};
  const values: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"?(.*?)"?\s*$/.exec(line);
    if (match) values[match[1]!] = match[2]!;
  }
  return values;
}

export function e2eDatabaseUrl(): string {
  const url = process.env.E2E_DATABASE_URL ?? readDotEnv().E2E_DATABASE_URL;
  if (!url) throw new Error("E2E_DATABASE_URL is not set (see .env.example).");
  if (!/e2e/.test(url)) throw new Error("E2E_DATABASE_URL must point to a dedicated e2e database.");
  return url;
}

/**
 * The table owner's URL for the e2e database (migrations, the reset before a run): the user of
 * MIGRATION_DATABASE_URL on the e2e database. The server under test runs as the app user.
 */
export function e2eOwnerDatabaseUrl(): string {
  const url = ownerUrlFor(e2eDatabaseUrl(), process.env.MIGRATION_DATABASE_URL ?? readDotEnv().MIGRATION_DATABASE_URL);
  if (!databaseName(url).includes("e2e")) throw new Error("Refusing to prepare a non-e2e database.");
  return url;
}

/** Environment for the Next.js server under test (never the development database). */
export function e2eServerEnv(): Record<string, string> {
  const fileEnv = readDotEnv();
  return {
    NODE_ENV: "production",
    DATABASE_URL: e2eDatabaseUrl(),
    // Next.js loads .env too, and a value set here wins over it: keep the development owner's URL and,
    // above all, the real email account out of the server under test (it must never send an email).
    MIGRATION_DATABASE_URL: "",
    BACKUP_DATABASE_URL: "",
    STORE_DATABASE_URL: "",
    // One app with both doors (the admin pages and the shop's webhooks), on this address only.
    APP_SURFACE: "all",
    STORE_URL: "",
    SMTP_HOST: "",
    SMTP_USER: "",
    SMTP_PASSWORD: "",
    EMAIL_FROM: "",
    EMAIL_PROVIDER: "smtp",
    BREVO_API_KEY: "",
    // Nor the owner's Razorpay keys: the e2e server never talks to Razorpay.
    RAZORPAY_KEY_ID: "",
    RAZORPAY_KEY_SECRET: "",
    RAZORPAY_WEBHOOK_SECRET: "",
    // Customer sign-in stays off (production would need a real Cloudflare bot check); the integration
    // tests and the two-app check cover it.
    BETTER_AUTH_SECRET: "",
    GOOGLE_CLIENT_ID: "",
    GOOGLE_CLIENT_SECRET: "",
    TURNSTILE_SECRET_KEY: "",
    TURNSTILE_SITE_KEY: "",
    AUTH_SECRET: process.env.AUTH_SECRET ?? fileEnv.AUTH_SECRET ?? "e2e-secret-e2e-secret-e2e-secret-e2e-secret-e2e",
    ADMIN_TOTP_KEY: E2E_ADMIN_TOTP_KEY,
    APP_URL: `http://localhost:${E2E_PORT}`,
    AUTH_URL: `http://localhost:${E2E_PORT}`,
    STORAGE_DRIVER: "local",
    STORAGE_LOCAL_DIR: path.join(ROOT, ".local", "e2e-storage"),
    LOG_LEVEL: "warn",
    API_RATE_LIMIT_PER_MINUTE: "2000",
  };
}
