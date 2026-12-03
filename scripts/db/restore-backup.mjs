/**
 * Restoring a backup — a plain `.dump` or an encrypted `.dump.age` — with pg_restore. Shared by
 * `pnpm db:restore` and `pnpm db:backup:check`.
 *
 * An encrypted backup is first decrypted, every piece checked, into a private temporary folder; only
 * a file that passed the check is handed to pg_restore, and the plain copy is deleted right after.
 */
import { createReadStream, createWriteStream, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import pg from "pg";

import { decryptStream, explainDecryptError, parsePrivateKeys } from "./backup-keys.mjs";
import { parseDatabaseUrl, pgBin, pgEnv, promptHidden, readEnvValue, runTool } from "./common.mjs";

/** The backup private key(s): from --key-file or BACKUP_PRIVATE_KEY_FILE, else pasted (not shown). */
export async function readPrivateKeys(keyFile) {
  const file = keyFile ?? readEnvValue("BACKUP_PRIVATE_KEY_FILE");
  if (file) return parsePrivateKeys(readFileSync(path.resolve(file), "utf8"));
  const typed = await promptHidden(
    "Paste the backup private key (AGE-SECRET-KEY-…; it is not shown) and press Enter: ",
  );
  return parsePrivateKeys(typed);
}

/**
 * Decrypts an encrypted backup into a private temporary folder. Returns its path and a clean-up that
 * never throws: it tries again for a while (on Windows a virus scanner can hold a new file briefly) and
 * says so if the plain copy could not be deleted.
 */
export async function decryptToTemporaryFile(file, privateKeys) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "saree-restore-"));
  const cleanup = () => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      console.error(
        `Could not delete the decrypted copy in ${dir} (${error.code ?? error.message}): delete that folder.`,
      );
    }
  };
  const plain = path.join(dir, "backup.dump");
  try {
    const decrypted = await decryptStream(Readable.toWeb(createReadStream(file)), privateKeys);
    await pipeline(Readable.fromWeb(decrypted), createWriteStream(plain, { mode: 0o600 }));
  } catch (error) {
    cleanup();
    // A full disk or a missing permission is not a damaged backup: report those as they are.
    if (typeof error?.code === "string" && /^E[A-Z]+$/.test(error.code)) throw error;
    throw explainDecryptError(error);
  }
  return { file: plain, cleanup };
}

/**
 * pg_restore into the database of `targetUrl`, replacing what is there, in one transaction: if anything
 * fails, the database is left as it was.
 */
export async function runPgRestore(file, targetUrl) {
  const db = parseDatabaseUrl(targetUrl);
  const result = await runTool(
    pgBin("pg_restore"),
    [
      "--clean",
      "--if-exists",
      "--no-owner",
      "--no-privileges",
      "--single-transaction",
      "--exit-on-error",
      "--host",
      db.host,
      "--port",
      db.port,
      "--username",
      db.user,
      "--dbname",
      db.database,
      file,
    ],
    { env: pgEnv(db) },
  );
  if (result.error) throw new Error(`Could not run pg_restore: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`pg_restore failed (exit ${result.status}). The database was left unchanged (single transaction).`);
  }
}

/** The main numbers of a database (null for a table the backup does not have). */
export async function summarizeDatabase(url) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const row = async (sql) => {
    try {
      return (await client.query(sql)).rows[0] ?? null;
    } catch {
      return null;
    }
  };
  try {
    const orders = await row("SELECT count(*)::int AS n, max(placed_at) AS newest FROM orders");
    const customers = await row("SELECT count(*)::int AS n FROM customers");
    const products = await row("SELECT count(*)::int AS n FROM products");
    const invoices = await row("SELECT count(*)::int AS n FROM invoices");
    const migration = await row(
      "SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name DESC LIMIT 1",
    );
    return {
      orders: orders?.n ?? null,
      newestOrder: orders?.newest ?? null,
      customers: customers?.n ?? null,
      products: products?.n ?? null,
      invoices: invoices?.n ?? null,
      migration: migration?.name ?? null,
    };
  } finally {
    await client.end();
  }
}

function utc(date) {
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** The summary as lines for the terminal. */
export function describeSummary(summary) {
  const counts = [
    ["orders", summary.orders],
    ["customers", summary.customers],
    ["products", summary.products],
    ["invoices", summary.invoices],
  ]
    .filter(([, n]) => n !== null)
    .map(([label, n]) => `${n.toLocaleString("en-IN")} ${n === 1 ? label.slice(0, -1) : label}`);
  const lines = [`  It holds ${counts.length > 0 ? counts.join(", ") : "no shop tables"}.`];
  if (summary.newestOrder) lines.push(`  Newest order: ${utc(new Date(summary.newestOrder))}.`);
  if (summary.migration) lines.push(`  Database version: ${summary.migration}.`);
  return lines;
}

/** When the backup was made, from its file name (backup-<db>-<UTC time>.dump[.age]); null if unknown. */
export function backupTimeFromName(file) {
  const match = /-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})\.dump(\.age)?$/.exec(path.basename(file));
  return match ? new Date(`${match[1]}T${match[2]}:${match[3]}:${match[4]}Z`) : null;
}

export { utc as formatUtc };
