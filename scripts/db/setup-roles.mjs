#!/usr/bin/env node
/**
 * Sets up the database users on a server (docs/operations.md#database-users):
 *
 *   DB_ADMIN_URL="postgresql://postgres:<password>@localhost:5432/saree" pnpm db:roles -- --env-file .env
 *
 * - DB_ADMIN_URL is a superuser connection to the shop's database. It is read from the environment
 *   only (never from the command line), so it stays out of the shell history and the process list.
 * - Creates saree_owner, saree_app, saree_backup and saree_store (or updates them), makes saree_owner
 *   own the database and everything in it, and applies the rights (scripts/db/roles.mjs). Safe to run
 *   again.
 * - Writes DATABASE_URL (saree_app), MIGRATION_DATABASE_URL (saree_owner), BACKUP_DATABASE_URL
 *   (saree_backup) and STORE_DATABASE_URL (saree_store: the shop app's DATABASE_URL) into the env file
 *   (default: the project's .env). Passwords already in that file for these users are kept; the others
 *   are generated. Nothing secret is printed.
 *
 * For the project-local development cluster, `pnpm db:local:init` does all of this by itself.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { envFileValue, parseDatabaseUrl, projectRoot, upsertEnvLine } from "./common.mjs";
import {
  applyPrivileges,
  connect,
  ensureRoles,
  generatePassword,
  inTransaction,
  isSuperuser,
  passwordFromUrl,
  ROLES,
  tableOwner,
  takeOwnership,
  urlWithCredentials,
} from "./roles.mjs";

const args = process.argv.slice(2);
const envIndex = args.indexOf("--env-file");
const envFile = path.resolve(envIndex >= 0 && args[envIndex + 1] ? args[envIndex + 1] : path.join(projectRoot, ".env"));
const adminUrl = process.env.DB_ADMIN_URL;
if (!adminUrl) {
  console.error(
    'Set DB_ADMIN_URL to a superuser connection to the shop database, e.g. DB_ADMIN_URL="postgresql://postgres:…@localhost:5432/saree".',
  );
  process.exit(1);
}
const { database } = parseDatabaseUrl(adminUrl);
let content = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";

const passwords = {
  app: passwordFromUrl(envFileValue(content, "DATABASE_URL"), ROLES.app) ?? generatePassword(),
  owner: passwordFromUrl(envFileValue(content, "MIGRATION_DATABASE_URL"), ROLES.owner) ?? generatePassword(),
  backup: passwordFromUrl(envFileValue(content, "BACKUP_DATABASE_URL"), ROLES.backup) ?? generatePassword(),
  store: passwordFromUrl(envFileValue(content, "STORE_DATABASE_URL"), ROLES.store) ?? generatePassword(),
};

const client = await connect(adminUrl);
try {
  if (!(await isSuperuser(client))) {
    throw new Error(
      "DB_ADMIN_URL must connect as a superuser. On a managed database without one, follow the manual steps in docs/operations.md#database-users.",
    );
  }
  await ensureRoles(client, { passwords });
  await inTransaction(client, async () => {
    await takeOwnership(client, database);
    await applyPrivileges(client, database);
  });
  const owner = await tableOwner(client);
  console.log(`Users ${Object.values(ROLES).join(", ")} are ready; "${database}" belongs to ${ROLES.owner}.`);
  if (owner === null) console.log("No tables yet: run `pnpm db:deploy` (it applies the rights to new tables).");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await client.end();
}

if (!process.exitCode) {
  // The app's URL keeps the host, port, database and parameters it already uses, else the admin URL's.
  const base = envFileValue(content, "DATABASE_URL") || adminUrl;
  content = upsertEnvLine(content, "DATABASE_URL", urlWithCredentials(base, ROLES.app, passwords.app, database));
  content = upsertEnvLine(
    content,
    "MIGRATION_DATABASE_URL",
    urlWithCredentials(base, ROLES.owner, passwords.owner, database),
  );
  content = upsertEnvLine(
    content,
    "BACKUP_DATABASE_URL",
    urlWithCredentials(base, ROLES.backup, passwords.backup, database),
  );
  content = upsertEnvLine(
    content,
    "STORE_DATABASE_URL",
    urlWithCredentials(base, ROLES.store, passwords.store, database),
  );
  writeFileSync(envFile, content, { mode: 0o600 });
  console.log(`Wrote DATABASE_URL, MIGRATION_DATABASE_URL, BACKUP_DATABASE_URL and STORE_DATABASE_URL to ${envFile}.`);
  console.log(
    "Production: keep MIGRATION_DATABASE_URL out of the running app's environment, and give the shop app STORE_DATABASE_URL as its DATABASE_URL (see docs/operations.md#database-users).",
  );
}
