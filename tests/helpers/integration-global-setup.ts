import { execSync } from "node:child_process";
import path from "node:path";

import { configureTestEnvironment } from "./env";

/**
 * Prepares the test database once before the integration suite: applies all migrations as the table
 * owner, then gives the app user its rights (scripts/db/grants.mjs), exactly as `pnpm db:deploy` does.
 * `configureTestEnvironment` points MIGRATION_DATABASE_URL at the test database first.
 */
export default function setup(): void {
  configureTestEnvironment();
  const root = path.resolve(import.meta.dirname, "../..");
  const options = { cwd: root, env: { ...process.env }, stdio: "pipe" } as const;
  execSync("pnpm exec prisma migrate deploy", options);
  execSync("node scripts/db/grants.mjs", options);
}
