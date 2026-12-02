#!/usr/bin/env node
/**
 * Re-applies the database users' rights (scripts/db/roles.mjs) as the table owner. `pnpm db:deploy`,
 * `pnpm db:migrate` and `pnpm db:restore` run it afterwards; run it by hand with `pnpm db:grants`.
 *
 * Connects with MIGRATION_DATABASE_URL (environment or .env), else DATABASE_URL. Changes nothing while
 * the app's own user owns the tables (a single-user setup, see docs/operations.md#database-users).
 */
import { readOwnerDatabaseUrl, parseDatabaseUrl } from "./common.mjs";
import { applyPrivileges, connect, inTransaction, ROLES, tableOwner } from "./roles.mjs";

const url = readOwnerDatabaseUrl();
const { database } = parseDatabaseUrl(url);
const client = await connect(url);
try {
  const owner = await tableOwner(client);
  if (owner === null) {
    console.log(`grants: no migrations in "${database}" yet; nothing to do.`);
  } else if (owner !== ROLES.owner) {
    console.log(
      `grants: the tables of "${database}" belong to "${owner}", not "${ROLES.owner}" (one database user for everything); ` +
        "nothing changed. See docs/operations.md#database-users.",
    );
  } else {
    await inTransaction(client, () => applyPrivileges(client, database));
    console.log(`grants: rights of ${ROLES.app}, ${ROLES.backup} and ${ROLES.store} applied in "${database}".`);
  }
} catch (error) {
  console.error(`grants failed: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
