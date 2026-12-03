#!/usr/bin/env node
/**
 * Database backup with pg_dump (custom format, compressed, restorable with pg_restore).
 *
 *   pnpm db:backup                      # into backups/
 *   pnpm db:backup -- --out D:/backups  # another folder
 *   pnpm db:backup -- --no-upload       # do not copy this one to the bucket
 *   pnpm db:backup -- --plain           # without BACKUP_PUBLIC_KEY: an unencrypted copy, on purpose
 *
 * Encrypted when BACKUP_PUBLIC_KEY is set: pg_dump's output is encrypted as it is written, so no
 * unencrypted copy ever reaches the disk (backups/backup-<db>-<UTC time>.dump.age; see backup-keys.mjs).
 * Without a key it refuses to run, unless --plain asks for a plain backups/backup-<db>-<UTC time>.dump
 * (a development computer): a server whose key went missing must not quietly write unencrypted dumps.
 *
 * Off-site when the BACKUP_S3_* bucket settings are set too: the encrypted file is copied to the
 * bucket, under daily/ every time and under monthly/ the first time each month (see offsite.mjs).
 * Then only the newest BACKUP_KEEP_LOCAL (default 7) encrypted copies are kept here. A bucket without a
 * public key is refused: backups only ever leave this computer encrypted. BACKUP_HEALTHCHECK_URL, if
 * set, is called after every run (…/fail when it failed), so a backup that fails, or stops running
 * at all, gets noticed (docs/operations.md#off-site-backups).
 *
 * Connects as the read-only backup user (BACKUP_DATABASE_URL, see docs/operations.md#database-users),
 * else DATABASE_URL, from the environment or .env. The password is passed to pg_dump via PGPASSWORD,
 * never on the command line. Requires pg_dump (same or newer major version as the server) on PATH
 * or PG_BIN. Image files are NOT in the database — back up STORAGE_LOCAL_DIR (or rely on S3 versioning).
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, createWriteStream, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { encryptStream, parsePublicKeys } from "./backup-keys.mjs";
import { commandLine, parseDatabaseUrl, pgBin, pgEnv, projectRoot, readEnvValue, runTool } from "./common.mjs";
import {
  backupFileName,
  healthcheckUrl,
  localCopiesToKeep,
  monthlyCopyDue,
  monthlyStateFile,
  offsiteConfig,
  pingHealthcheck,
  plannedUploads,
  pruneLocalCopies,
  putObject,
  recordMonthlyCopy,
  retainUntil,
} from "./offsite.mjs";

// A dump holds every customer's details and the admin's password hash: only the owner may read it.
process.umask(0o077);

const { values: options } = commandLine(
  { out: { type: "string" }, "no-upload": { type: "boolean" }, plain: { type: "boolean" } },
  "pnpm db:backup [-- --out <folder>] [--no-upload] [--plain]",
);
const outDir = path.resolve(options.out ?? path.join(projectRoot, "backups"));

function formatSize(bytes) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MiB` : `${(bytes / 1024).toFixed(1)} KiB`;
}

function pgDumpArgs(db) {
  return [
    "--format=custom",
    "--compress=6",
    "--no-owner",
    "--no-privileges",
    // Rate-limit counters are throw-away (and row-filtered for the shop app, which pg_dump refuses to
    // read through): the tables are kept, their rows are not.
    "--exclude-table-data=rate_limit_buckets",
    "--exclude-table-data=customer_rate_limits",
    "--host",
    db.host,
    "--port",
    db.port,
    "--username",
    db.user,
    "--dbname",
    db.database,
  ];
}

/** Plain pg_dump into a file (no encryption key configured). */
async function dumpToFile(db, file) {
  if (existsSync(file)) throw new Error(`${path.basename(file)} already exists, and a backup never replaces another`);
  const result = await runTool(pgBin("pg_dump"), [...pgDumpArgs(db), "--file", file], { env: pgEnv(db) });
  if (result.error) throw new Error(`could not run pg_dump (${result.error.message})`);
  if (result.status !== 0 || !existsSync(file)) {
    rmSync(file, { force: true });
    throw new Error(`pg_dump failed (exit ${result.status}); its message is above`);
  }
  chmodSync(file, 0o600); // No effect on Windows, where the folder's permissions apply.
  return statSync(file).size;
}

/** Passes pg_dump's output through, refusing anything that is not a custom-format archive. */
function pgDumpSignatureCheck() {
  let head = Buffer.alloc(0);
  let checked = false;
  return new TransformStream({
    transform(chunk, controller) {
      if (checked) return controller.enqueue(chunk);
      head = Buffer.concat([head, chunk]);
      if (head.length < 5) return;
      if (head.subarray(0, 5).toString("latin1") !== "PGDMP")
        throw new Error("pg_dump's output is not a backup archive");
      checked = true;
      controller.enqueue(new Uint8Array(head));
    },
    flush() {
      if (!checked) throw new Error("pg_dump produced no backup (its message, if any, is above)");
    },
  });
}

/**
 * pg_dump → encryption → file, in one stream: only encrypted bytes reach the disk. Returns the file's
 * size, SHA-256 and MD5 (for the upload's integrity checks).
 */
async function dumpEncrypted(db, file, publicKeys) {
  if (existsSync(file)) throw new Error(`${path.basename(file)} already exists, and a backup never replaces another`);
  const child = spawn(pgBin("pg_dump"), pgDumpArgs(db), { stdio: ["ignore", "pipe", "pipe"], env: pgEnv(db) });
  child.stderr.on("data", (chunk) => process.stderr.write(chunk)); // pg_dump explains its own failures
  const exited = new Promise((resolve) => {
    child.once("error", (error) => resolve({ error }));
    child.once("close", (code) => resolve({ code }));
  });
  const sha256 = createHash("sha256");
  const md5 = createHash("md5");
  let size = 0;
  let streamError = null;
  try {
    const encrypted = await encryptStream(Readable.toWeb(child.stdout).pipeThrough(pgDumpSignatureCheck()), publicKeys);
    await pipeline(
      Readable.fromWeb(encrypted),
      async function* measure(source) {
        for await (const chunk of source) {
          sha256.update(chunk);
          md5.update(chunk);
          size += chunk.length;
          yield chunk;
        }
      },
      createWriteStream(file, { mode: 0o600, flags: "wx" }), // never over an existing backup
    );
  } catch (error) {
    streamError = error;
    child.kill(); // never leave pg_dump blocked on a pipe nobody reads
  }
  const result = await exited;
  const failure = result.error
    ? new Error(`could not run pg_dump (${result.error.message}); install the PostgreSQL client tools or set PG_BIN`)
    : (streamError ??
      (result.code !== 0 ? new Error(`pg_dump failed (exit ${result.code ?? "killed"}); its message is above`) : null));
  if (failure) {
    // Remove the incomplete file; one that already existed (the name was taken) is not ours to remove.
    if (streamError?.code !== "EEXIST") rmSync(file, { force: true });
    throw failure;
  }
  return { size, sha256Hex: sha256.digest("hex"), md5Base64: md5.digest("base64") };
}

/** One backup run; returns a one-line summary for the health check service. */
async function run() {
  const publicKeys = parsePublicKeys(readEnvValue("BACKUP_PUBLIC_KEY"));
  const bucket = options["no-upload"] ? null : offsiteConfig(readEnvValue);
  if (bucket && publicKeys.length === 0) {
    throw new Error(
      "a backup bucket is set (BACKUP_S3_*) but BACKUP_PUBLIC_KEY is not, and backups only leave this computer " +
        "encrypted. Make a key pair with `pnpm db:backup:key` and set BACKUP_PUBLIC_KEY",
    );
  }
  if (publicKeys.length === 0 && !options.plain) {
    throw new Error(
      "BACKUP_PUBLIC_KEY is not set, so this backup would not be encrypted. Make a key pair with " +
        "`pnpm db:backup:key` and set BACKUP_PUBLIC_KEY, or pass --plain to write an unencrypted backup on " +
        "purpose (a development computer only)",
    );
  }
  const keep = localCopiesToKeep(readEnvValue);
  const databaseUrl = readEnvValue("BACKUP_DATABASE_URL") ?? readEnvValue("DATABASE_URL");
  if (!databaseUrl) throw new Error("BACKUP_DATABASE_URL (or DATABASE_URL) is not set (environment or .env)");
  const db = parseDatabaseUrl(databaseUrl);
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const at = new Date();

  if (publicKeys.length === 0) {
    const file = path.join(outDir, backupFileName(db.database, at, { encrypted: false }));
    const size = await dumpToFile(db, file);
    console.log(`Backup written (not encrypted): ${file} (${formatSize(size)})`);
    console.log("It holds every customer's details: keep it private. Set BACKUP_PUBLIC_KEY to encrypt backups.");
    return `Backup written (not encrypted): ${path.basename(file)} (${formatSize(size)})`;
  }

  const fileName = backupFileName(db.database, at);
  const file = path.join(outDir, fileName);
  const written = await dumpEncrypted(db, file, publicKeys);
  console.log(`Encrypted backup written: ${file} (${formatSize(written.size)})`);
  if (!bucket) return `Encrypted backup written: ${fileName} (${formatSize(written.size)}); not copied off-site`;

  const stateFile = monthlyStateFile(outDir, db.database);
  const monthly = monthlyCopyDue(stateFile, at);
  for (const upload of plannedUploads(bucket, fileName, { monthly })) {
    await putObject(bucket, upload.key, file, {
      ...written,
      retainUntil: retainUntil(at, upload.retainDays),
      log: (line) => console.warn(line),
    });
    console.log(`Copied off-site: ${upload.key}${upload.kind === "monthly" ? " (this month's long-term copy)" : ""}`);
  }
  if (monthly) recordMonthlyCopy(stateFile, at);
  const removed = pruneLocalCopies(outDir, db.database, keep);
  if (removed > 0) {
    console.log(`Removed ${removed} older local cop${removed === 1 ? "y" : "ies"} (keeping the newest ${keep}).`);
  }
  return `Backup ${fileName} (${formatSize(written.size)}) copied off-site${monthly ? " (daily and monthly)" : ""}`;
}

let pingUrl = null;
try {
  pingUrl = healthcheckUrl(readEnvValue);
  const summary = await run();
  await pingHealthcheck(pingUrl, { ok: true, message: summary, log: (line) => console.warn(line) });
} catch (error) {
  const message = (error instanceof Error ? error.message : String(error)).replace(/\.$/, "");
  console.error(`Backup failed: ${message}.`);
  await pingHealthcheck(pingUrl, {
    ok: false,
    message: `Backup failed: ${message}`,
    log: (line) => console.warn(line),
  });
  process.exitCode = 1;
}
