#!/usr/bin/env node
/**
 * The monthly restore test: proves that a backup really opens and restores, without touching the
 * shop's database. Run it on your own computer, with the local database running:
 *
 *   pnpm db:backup:check -- <backup file>                       # asks for the private key if encrypted
 *   pnpm db:backup:check -- <backup file> --key-file <key file>
 *   pnpm db:backup:check -- <backup file> --keep                # keep the check database to look around
 *
 * It restores into a separate database, "<your database>_restore_check", on the same PostgreSQL server
 * as MIGRATION_DATABASE_URL (made fresh each time, by the table owner), shows what is in it (orders,
 * customers, products, invoices, the newest order), then removes it again.
 */
import { existsSync } from "node:fs";
import path from "node:path";

import pg from "pg";

import { isEncryptedBackup } from "./backup-keys.mjs";
import { commandLine, parseDatabaseUrl, readOwnerDatabaseUrl } from "./common.mjs";
import {
  backupTimeFromName,
  decryptToTemporaryFile,
  describeSummary,
  formatUtc,
  readPrivateKeys,
  runPgRestore,
  summarizeDatabase,
} from "./restore-backup.mjs";

const USAGE = "pnpm db:backup:check -- <backup.dump.age | backup.dump> [--key-file <file>] [--keep]";
const { values, positionals } = commandLine({ "key-file": { type: "string" }, keep: { type: "boolean" } }, USAGE);
const file = positionals[0] ? path.resolve(positionals[0]) : null;
if (!file || !existsSync(file) || positionals.length > 1) {
  console.error(`Usage: ${USAGE}`);
  process.exit(1);
}

const ownerUrl = readOwnerDatabaseUrl();
const source = parseDatabaseUrl(ownerUrl);
const checkName = `${source.database}_restore_check`.slice(0, 63);
if (source.database.endsWith("_restore_check")) {
  console.error("MIGRATION_DATABASE_URL points at a check database; point it at the shop's database.");
  process.exit(1);
}
const checkUrl = (() => {
  const url = new URL(ownerUrl);
  url.pathname = `/${encodeURIComponent(checkName)}`;
  return url.toString();
})();
const quoted = `"${checkName.replace(/"/g, '""')}"`;

/** Runs SQL as the table owner on the shop's database (CREATE / DROP DATABASE cannot run inside it). */
async function asOwner(sql) {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/**
 * Removes the check database. A plain DROP waits a few seconds for closing sessions and stops the
 * database's own clean-up worker (autovacuum) itself; WITH (FORCE) only as a fallback, since it refuses
 * to run when any connection belongs to a role the table owner may not stop (such as that worker).
 */
async function dropCheckDatabase() {
  try {
    await asOwner(`DROP DATABASE IF EXISTS ${quoted}`);
  } catch (error) {
    if (error?.code !== "55006") throw error; // 55006 = still in use by another session
    await asOwner(`DROP DATABASE IF EXISTS ${quoted} WITH (FORCE)`);
  }
}

const madeAt = backupTimeFromName(file);
console.log(`Checking ${path.basename(file)}${madeAt ? ` (made ${formatUtc(madeAt)})` : ""}`);

let plain = { file, cleanup() {} };
let created = false;
let failed = false;
try {
  if (await isEncryptedBackup(file)) {
    plain = await decryptToTemporaryFile(file, await readPrivateKeys(values["key-file"]));
    console.log("  Opened with the private key; every part passed the integrity check.");
  } else {
    console.log("  This backup is not encrypted.");
  }
  try {
    await dropCheckDatabase();
    await asOwner(`CREATE DATABASE ${quoted}`);
    created = true;
  } catch (error) {
    if (error?.code === "42501") {
      throw new Error(
        `The table owner (${source.user}) may not create databases on ${source.host}:${source.port}. Run the check on ` +
          "your computer's local database (pnpm db:local:start), whose owner may.",
      );
    }
    if (error?.code === "ECONNREFUSED") {
      throw new Error(
        `No database server answers at ${source.host}:${source.port}. Start your local one with pnpm db:local:start.`,
      );
    }
    throw error;
  }
  await runPgRestore(plain.file, checkUrl);
  console.log(`  Restored into the check database ${checkName}.`);
  for (const line of describeSummary(await summarizeDatabase(checkUrl))) console.log(line);
} catch (error) {
  console.error(`  ${error instanceof Error ? error.message : String(error)}`);
  failed = true;
} finally {
  plain.cleanup();
}

if (created && !values.keep) {
  try {
    await dropCheckDatabase();
    console.log("  The check database was removed again.");
  } catch (error) {
    console.error(`  Could not remove the check database ${checkName}: ${error.message}`);
  }
} else if (created) {
  console.log(`  Kept the check database ${checkName}; remove it with: DROP DATABASE ${quoted};`);
}

if (failed) {
  console.error("The check FAILED, for the reason above.");
  process.exitCode = 1;
} else {
  console.log("The check passed: this backup restores.");
}
