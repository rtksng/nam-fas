import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { databaseName, ownerUrlFor, withCredentialsOf } from "./database-urls";

/** Minimal .env parser for tests (Next.js / Prisma loaders are not available here). */
export function readDotEnv(file = path.resolve(import.meta.dirname, "../../.env")): Record<string, string> {
  if (!existsSync(file)) return {};
  const values: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    let value = match[2] ?? "";
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[match[1]!] = value;
  }
  return values;
}

/**
 * Points the app at the test database. Integration tests must never run against the development
 * database: TEST_DATABASE_URL is required and must differ from DATABASE_URL.
 */
export function configureTestEnvironment(): void {
  const fileEnv = readDotEnv();
  let testUrl = process.env.TEST_DATABASE_URL ?? fileEnv.TEST_DATABASE_URL;
  if (!testUrl) throw new Error("TEST_DATABASE_URL is not set (see .env.example).");
  // TEST_DB_NAME=products → use database "saree_test_products" on the same server (parallel test runs).
  const dbName = process.env.TEST_DB_NAME;
  if (dbName) {
    if (!/^[a-z0-9_]+$/.test(dbName)) throw new Error("TEST_DB_NAME may only contain a-z, 0-9 and _.");
    const url = new URL(testUrl);
    url.pathname = `/saree_test_${dbName}`;
    testUrl = url.toString();
    process.env.TEST_DATABASE_URL = testUrl;
  }
  const devUrl = process.env.DATABASE_URL_DEV ?? fileEnv.DATABASE_URL;
  if (devUrl && devUrl === testUrl) throw new Error("TEST_DATABASE_URL must not equal DATABASE_URL.");
  // Migrations and the reset between tests run as the table owner, on the test database (never the
  // development one); the code under test runs as the restricted app user, like production.
  const ownerUrl = ownerUrlFor(testUrl, process.env.MIGRATION_DATABASE_URL ?? fileEnv.MIGRATION_DATABASE_URL);
  if (!databaseName(ownerUrl).includes("test")) {
    throw new Error(`Refusing to prepare a non-test database: ${databaseName(ownerUrl)}`);
  }
  // The read-only backup user on the test database, for the database-user checks (when configured).
  const backupSource =
    process.env.TEST_BACKUP_DATABASE_URL ?? process.env.BACKUP_DATABASE_URL ?? fileEnv.BACKUP_DATABASE_URL;
  if (backupSource) process.env.TEST_BACKUP_DATABASE_URL = withCredentialsOf(testUrl, backupSource);
  // The shop app's user on the test database, for the same checks (when configured).
  const storeSource =
    process.env.TEST_STORE_DATABASE_URL ?? process.env.STORE_DATABASE_URL ?? fileEnv.STORE_DATABASE_URL;
  if (storeSource) process.env.TEST_STORE_DATABASE_URL = withCredentialsOf(testUrl, storeSource);
  Object.assign(process.env, {
    NODE_ENV: "test",
    // One app serving both doors, unless a test says otherwise.
    APP_SURFACE: "all",
    STORE_URL: "",
    DATABASE_URL: testUrl,
    TEST_DATABASE_URL: testUrl,
    MIGRATION_DATABASE_URL: ownerUrl,
    AUTH_SECRET: process.env.AUTH_SECRET ?? fileEnv.AUTH_SECRET ?? "test-secret-test-secret-test-secret-test-secret",
    APP_URL: "http://localhost:3000",
    STORAGE_DRIVER: "local",
    LOG_LEVEL: process.env.LOG_LEVEL ?? "error",
    DATABASE_POOL_MAX: "5",
    // Razorpay is off unless a test points it at the fake Razorpay (tests/helpers/fake-razorpay.ts).
    RAZORPAY_KEY_ID: "",
    RAZORPAY_KEY_SECRET: "",
    RAZORPAY_WEBHOOK_SECRET: "",
    // Website customer sign-in: on, with a test-only secret; no Google and no bot check (no network).
    BETTER_AUTH_SECRET: "test-customer-sign-in-secret-test-customer-sign-in-secret",
    GOOGLE_CLIENT_ID: "",
    GOOGLE_CLIENT_SECRET: "",
    TURNSTILE_SECRET_KEY: "",
    TURNSTILE_SITE_KEY: "",
  });
}
