import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { hash } from "@node-rs/argon2";
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../../../src/generated/prisma/client";

import { CREDENTIALS_FILE, e2eOwnerDatabaseUrl, ROOT } from "./env";

/**
 * Prepares the isolated e2e database as its table owner: applies migrations and the app user's rights
 * (as `pnpm db:deploy` does), truncates all data, seeds settings and categories, and creates the
 * administrator with freshly generated credentials (stored git-ignored in .local/e2e-admin.json for the
 * tests; never printed). The server under test then runs as the restricted app user.
 */
export default async function globalSetup(): Promise<void> {
  const databaseUrl = e2eOwnerDatabaseUrl();
  const ownerEnv = { ...process.env, DATABASE_URL: databaseUrl, MIGRATION_DATABASE_URL: databaseUrl };
  execSync("pnpm exec prisma migrate deploy", { cwd: ROOT, env: ownerEnv, stdio: "pipe" });
  execSync("node scripts/db/grants.mjs", { cwd: ROOT, env: ownerEnv, stdio: "pipe" });

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl, options: "-c TimeZone=UTC" }),
  });
  try {
    const tables = await prisma.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    if (tables.length > 0) {
      await prisma.$executeRawUnsafe(
        `TRUNCATE TABLE ${tables.map((t) => `"public"."${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`,
      );
    }
    execSync("pnpm exec tsx prisma/seed.ts", { cwd: ROOT, env: ownerEnv, stdio: "pipe" });

    const email = "e2e-owner@example.test";
    const password = `E2e-${randomBytes(12).toString("base64url")}9`;
    await prisma.admin.create({
      data: {
        email,
        name: "E2E Owner",
        passwordHash: await hash(password, {
          algorithm: 2,
          memoryCost: 19_456,
          timeCost: 2,
          parallelism: 1,
          outputLen: 32,
        }),
      },
    });
    await prisma.businessSettings.update({
      where: { id: 1 },
      data: {
        shopName: "E2E Saree Shop",
        businessAddress: {
          line1: "1 Silk Street",
          city: "Bengaluru",
          state: "Karnataka",
          pincode: "560002",
          country: "India",
        },
        pickupAddress: {
          line1: "1 Silk Street",
          city: "Bengaluru",
          state: "Karnataka",
          pincode: "560002",
          country: "India",
        },
      },
    });
    mkdirSync(path.dirname(CREDENTIALS_FILE), { recursive: true });
    writeFileSync(CREDENTIALS_FILE, JSON.stringify({ email, password }), { mode: 0o600 });
  } finally {
    await prisma.$disconnect();
  }
}
