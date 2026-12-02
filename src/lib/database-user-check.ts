import "server-only";

import { getEnv } from "@/config/env";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";

const FIX = "docs/operations.md#database-users";

/** The database user the shop app must run as: the database's own guards apply to this name only. */
export const STORE_DATABASE_USER = "saree_store";

/**
 * Startup check (instrumentation.ts) of the database user the app runs as. It reports when that user
 * could switch the database's own protections off: when it owns the tables (it could disable the
 * triggers or drop constraints) or is a superuser. The shop app (APP_SURFACE=store) must run as
 * saree_store: the triggers and row rules that hold a tampered-with shop app back are written for that
 * user, and another user (one that can read the admin's account, say) has none of them. In production
 * it also warns when the running app was given the table owner's URL, which belongs to deploys only.
 *
 * Returns the problems found (none when the check could not run). Never throws: in production the shop
 * app's startup refuses to go on when there are any (see instrumentation.ts).
 */
export async function checkDatabaseUser(): Promise<string[]> {
  const env = getEnv();
  const production = env.NODE_ENV === "production";
  const problems: string[] = [];
  const report = (message: string, context: Record<string, unknown>) => {
    problems.push(message);
    if (production) logger.error(message, context);
    else logger.warn(message, context);
  };
  try {
    const rows = await db.$queryRaw<
      { user: string; owns_tables: boolean; superuser: boolean; reads_admin: boolean | null }[]
    >`
      SELECT current_user AS "user",
             EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user) AS owns_tables,
             COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), false) AS superuser,
             CASE WHEN to_regclass('public.admins') IS NULL THEN NULL
                  ELSE has_table_privilege('public.admins', 'SELECT') END AS reads_admin`;
    const row = rows[0];
    if (row && (row.owns_tables || row.superuser)) {
      report("the app's database user could switch the database's protections off", {
        user: row.user,
        ownsTables: row.owns_tables,
        superuser: row.superuser,
        fix: FIX,
      });
    }
    if (row && env.APP_SURFACE === "store" && row.reads_admin) {
      report("the shop app's database user can read the admin's account: give the shop app saree_store", {
        user: row.user,
        fix: FIX,
      });
    }
    if (row && env.APP_SURFACE === "store" && row.user !== STORE_DATABASE_USER) {
      report(`the shop app must connect as ${STORE_DATABASE_USER}: the database's guards apply to that user only`, {
        user: row.user,
        fix: FIX,
      });
    }
  } catch (error) {
    logger.warn("database user check failed", { error });
  }
  if (production && process.env.MIGRATION_DATABASE_URL) {
    logger.warn("MIGRATION_DATABASE_URL is set for the running app: keep the table owner's password for deploys", {
      fix: FIX,
    });
  }
  return problems;
}

/** The error that stops the shop app's startup in production (null when nothing is wrong). */
export function storeStartupRefusal(problems: string[]): Error | null {
  if (problems.length === 0) return null;
  return new Error(`The shop app will not start: ${problems.join("; ")}. See ${FIX}.`);
}
