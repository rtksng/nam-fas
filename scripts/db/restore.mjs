#!/usr/bin/env node
/**
 * Restores a backup — a plain `.dump`, or an encrypted `.dump.age` from `pnpm db:backup` — into the
 * database of MIGRATION_DATABASE_URL (the table owner; else DATABASE_URL), or --target-url, then
 * re-applies the database users' rights (scripts/db/grants.mjs).
 *
 *   pnpm db:restore -- backups/backup-saree_dev-2026-11-26T10-00-00.dump.age --yes
 *   pnpm db:restore -- <file> --key-file <backup private key file> --yes
 *   pnpm db:restore -- <file> --target-url postgresql://user:pass@host:5432/saree_restore_check --yes
 *
 * An encrypted backup needs the backup private key: --key-file, BACKUP_PRIVATE_KEY_FILE, or paste it
 * when asked (it is not shown). To only check a backup, use `pnpm db:backup:check` instead.
 *
 * DESTRUCTIVE: existing objects in the target database are dropped and replaced (--clean --if-exists).
 * The --yes flag is required.
 */
import { existsSync } from "node:fs";
import path from "node:path";

import { isEncryptedBackup } from "./backup-keys.mjs";
import { commandLine, exitWhenFlushed, parseDatabaseUrl, readOwnerDatabaseUrl, runTool } from "./common.mjs";
import {
  decryptToTemporaryFile,
  describeSummary,
  readPrivateKeys,
  runPgRestore,
  summarizeDatabase,
} from "./restore-backup.mjs";

const USAGE =
  "pnpm db:restore -- <backup.dump | backup.dump.age> [--key-file <file>] [--target-url <postgres url>] --yes";
const { values, positionals } = commandLine(
  { yes: { type: "boolean" }, "target-url": { type: "string" }, "key-file": { type: "string" } },
  USAGE,
);
const file = positionals[0] ? path.resolve(positionals[0]) : null;
if (!file || !existsSync(file) || positionals.length > 1) {
  console.error(`Usage: ${USAGE}`);
  process.exit(1);
}
const targetUrl = values["target-url"] ?? readOwnerDatabaseUrl();
const db = parseDatabaseUrl(targetUrl);
if (!values.yes) {
  console.error(
    `This will REPLACE the contents of database "${db.database}" on ${db.host}:${db.port}. Re-run with --yes to continue.`,
  );
  process.exit(1);
}

let plain = { file, cleanup() {} };
let failed = false;
try {
  if (await isEncryptedBackup(file)) {
    const privateKeys = await readPrivateKeys(values["key-file"]);
    console.log("Opening and checking the encrypted backup…");
    plain = await decryptToTemporaryFile(file, privateKeys);
  }
  await runPgRestore(plain.file, targetUrl);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  failed = true;
} finally {
  plain.cleanup(); // the decrypted copy never outlives the restore
}
if (failed) await exitWhenFlushed(1);
console.log(`Restored ${path.basename(file)} into ${db.database}.`);

// The restored tables are new objects: give the app and backup users their rights again.
const grants = await runTool(process.execPath, [path.join(import.meta.dirname, "grants.mjs")], {
  env: { ...process.env, MIGRATION_DATABASE_URL: targetUrl },
});
if (grants.status !== 0) {
  console.error("Re-applying the database rights failed: run `pnpm db:grants` against this database.");
  await exitWhenFlushed(grants.status ?? 1);
}
for (const line of describeSummary(await summarizeDatabase(targetUrl))) console.log(line);
console.log("Run `pnpm db:deploy` if the backup predates newer migrations.");
