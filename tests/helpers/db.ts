import pg from "pg";

import { db, getDb } from "@/lib/db";

/**
 * The code under test connects as the restricted app user (`db`, DATABASE_URL). Emptying tables needs
 * the table owner (MIGRATION_DATABASE_URL on the test database, see tests/helpers/env.ts): TRUNCATE is
 * a right the app user deliberately does not have.
 */
let owner: pg.Client | null = null;

async function ownerClient(): Promise<pg.Client> {
  if (!owner) {
    const url = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL ?? "";
    if (!new URL(url).pathname.includes("test")) {
      throw new Error("Refusing to connect to a non-test database as its owner.");
    }
    const client = new pg.Client({ connectionString: url, application_name: "saree-tests-owner" });
    await client.connect();
    owner = client;
  }
  return owner;
}

/** Runs SQL as the table owner of the test database (resets, and checks of what only the owner may do). */
export async function queryAsOwner<Row extends pg.QueryResultRow = pg.QueryResultRow>(
  sql: string,
  values: unknown[] = [],
): Promise<pg.QueryResult<Row>> {
  return (await ownerClient()).query<Row>(sql, values);
}

/** Truncates every application table (TRUNCATE bypasses the row-level immutability triggers). */
export async function resetDatabase(): Promise<void> {
  const url = process.env.DATABASE_URL ?? "";
  if (!url.includes("test"))
    throw new Error(`Refusing to reset a non-test database: ${url.replace(/:[^:@/]+@/, ":***@")}`);
  const { rows } = await queryAsOwner<{ tablename: string }>(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'",
  );
  if (rows.length === 0) return;
  const list = rows.map((table) => `"public"."${table.tablename}"`).join(", ");
  await queryAsOwner(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

export async function disconnectDatabase(): Promise<void> {
  await getDb().$disconnect();
  await owner?.end();
  owner = null;
}

export { db };
