import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { decryptStream, generateKeyPair, privateKeyFileText } from "../../scripts/db/backup-keys.mjs";
import { BACKUP_ENV_KEYS } from "../../scripts/db/offsite.mjs";
import { queryAsOwner } from "../helpers/db";
import { type ReceivedRequest, s3Error, startFakeS3 } from "../helpers/fake-s3";
import { makeOrder, makeProduct } from "../helpers/factories";

/**
 * `pnpm db:backup` with encryption and a bucket, `pnpm db:backup:check` and `pnpm db:restore`, run as
 * the real scripts against the test database. The bucket and the health check service are a fake
 * server on 127.0.0.1; every backup setting is set here (empty = off), so a real bucket in .env is
 * never used.
 */

const ROOT = path.resolve(import.meta.dirname, "../..");
const BUCKET = "saree-test-backups";
const CHECK_DB = "saree_test_restore_check";
const TARGET_DB = "saree_test_restore_target";
/**
 * For the tests that create and drop a database: on Windows, DROP DATABASE waits for a checkpoint, and
 * right after the rest of the suite a scheduled checkpoint can take close to a minute.
 */
const DATABASE_TEST_TIMEOUT_MS = 180_000;

let bucket: Awaited<ReturnType<typeof startFakeS3>>;
let keys: { privateKey: string; publicKey: string };
let workDir: string;
let keyFile: string;

beforeAll(async () => {
  bucket = await startFakeS3();
  keys = await generateKeyPair();
  workDir = mkdtempSync(path.join(os.tmpdir(), "saree-offsite-it-"));
  keyFile = path.join(workDir, "backup-private-key.txt");
  writeFileSync(keyFile, privateKeyFileText({ ...keys, createdAt: new Date() }));
});

afterAll(async () => {
  await bucket.close();
  rmSync(workDir, { recursive: true, force: true });
  await queryAsOwner(`DROP DATABASE IF EXISTS ${TARGET_DB}`);
});

/** The scripts' environment: the test database, and every backup setting given here (empty = off). */
function scriptEnv(settings: Record<string, string> = {}): NodeJS.ProcessEnv {
  const blank = Object.fromEntries(BACKUP_ENV_KEYS.map((key: string) => [key, ""]));
  const backupUrl = process.env.TEST_BACKUP_DATABASE_URL ?? process.env.MIGRATION_DATABASE_URL;
  return { ...process.env, ...blank, BACKUP_DATABASE_URL: backupUrl, ...settings };
}

function bucketSettings(): Record<string, string> {
  return {
    BACKUP_PUBLIC_KEY: keys.publicKey,
    BACKUP_S3_ENDPOINT: bucket.endpoint,
    BACKUP_S3_BUCKET: BUCKET,
    BACKUP_S3_ACCESS_KEY_ID: "AKIDTEST",
    BACKUP_S3_SECRET_ACCESS_KEY: "secret-test-key",
    BACKUP_S3_PREFIX: "shop",
    BACKUP_HEALTHCHECK_URL: `${bucket.endpoint}/ping/test-check`,
  };
}

/** Runs a script without blocking this process (it serves the fake bucket the script talks to). */
function runScript(script: string, args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<{ status: number | null; stdout: string; stderr: string; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, "scripts/db", script), ...args], { cwd: ROOT, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr, output: `${stdout}\n${stderr}` }));
  });
}

function requestsSince(index: number): ReceivedRequest[] {
  return bucket.requests.slice(index);
}

const puts = (requests: ReceivedRequest[]) => requests.filter((request) => request.method === "PUT");
const pings = (requests: ReceivedRequest[]) =>
  requests.filter((request) => request.path.startsWith("/ping/")).map((request) => request.path);

async function decrypt(ciphertext: Buffer): Promise<Buffer> {
  const stream = await decryptStream(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(ciphertext));
        controller.close();
      },
    }),
    [keys.privateKey],
  );
  return Buffer.from(await new Response(stream).arrayBuffer());
}

function restoreTempDirs(): string[] {
  return readdirSync(os.tmpdir()).filter((name) => name.startsWith("saree-restore-"));
}

async function shopWithOneOrder() {
  const { variant } = await makeProduct({ stock: 5 });
  await makeOrder({ lines: [{ variantId: variant.id, quantity: 1 }], placedAt: new Date("2026-11-20T10:00:00Z") });
}

describe("pnpm db:backup with a bucket", () => {
  it(
    "encrypts while dumping, copies daily and monthly, pings, and the copy restores in the check",
    async () => {
      await shopWithOneOrder();
      const out = mkdtempSync(path.join(workDir, "out-"));
      const start = bucket.requests.length;
      const tempDirsBefore = restoreTempDirs();

      const run = await runScript("backup.mjs", ["--out", out], scriptEnv(bucketSettings()));
      expect(run.status, run.output).toBe(0);

      // Only the encrypted file reaches the disk.
      const backup = readdirSync(out).find((name) => name.endsWith(".dump.age"))!;
      expect(backup).toMatch(/^backup-saree_test-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.dump\.age$/);
      expect(readdirSync(out).sort()).toEqual([".monthly-copy-saree_test", backup]);
      const local = readFileSync(path.join(out, backup));
      expect(local.subarray(0, 22).toString("latin1")).toBe("age-encryption.org/v1\n");

      const uploads = puts(requestsSince(start));
      expect(uploads.map((request) => request.path)).toEqual([
        `/${BUCKET}/shop/daily/${backup}`,
        `/${BUCKET}/shop/monthly/${backup}`,
      ]);
      for (const upload of uploads) expect(upload.body.equals(local)).toBe(true);
      expect(pings(requestsSince(start))).toEqual(["/ping/test-check"]);
      expect(requestsSince(start).at(-1)!.body.toString()).toContain("copied off-site (daily and monthly)");

      // The copy in the bucket opens with the private key: a pg_dump archive.
      expect((await decrypt(uploads[0]!.body)).subarray(0, 5).toString("latin1")).toBe("PGDMP");

      // The monthly restore test, on the local copy.
      const check = await runScript("backup-check.mjs", [path.join(out, backup), "--key-file", keyFile], scriptEnv());
      expect(check.status, check.output).toBe(0);
      expect(check.stdout).toContain("every part passed the integrity check");
      expect(check.stdout).toContain("It holds 1 order, 1 customer, 1 product, 0 invoices.");
      expect(check.stdout).toContain("Newest order: 2026-11-20 10:00 UTC.");
      expect(check.stdout).toContain("The check database was removed again.");
      expect(check.stdout).toContain("The check passed: this backup restores.");
      const { rows } = await queryAsOwner("SELECT 1 FROM pg_database WHERE datname = $1", [CHECK_DB]);
      expect(rows).toEqual([]);
      // The decrypted copy was deleted.
      expect(restoreTempDirs()).toEqual(tempDirsBefore);
    },
    DATABASE_TEST_TIMEOUT_MS,
  );

  it("makes the monthly copy once a month and keeps only the newest local copies", async () => {
    const out = mkdtempSync(path.join(workDir, "out-"));
    const env = scriptEnv({ ...bucketSettings(), BACKUP_KEEP_LOCAL: "1" });
    const start = bucket.requests.length;
    const first = await runScript("backup.mjs", ["--out", out], env);
    expect(first.status, first.output).toBe(0);
    const firstName = readdirSync(out).find((name) => name.endsWith(".dump.age"))!;
    // Backups are named to the second, and a backup never replaces another.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const second = await runScript("backup.mjs", ["--out", out], env);
    expect(second.status, second.output).toBe(0);

    const secondName = readdirSync(out).find((name) => name.endsWith(".dump.age"))!;
    expect(secondName).not.toBe(firstName);
    expect(readdirSync(out).sort()).toEqual([".monthly-copy-saree_test", secondName]);
    expect(second.stdout).toContain("Removed 1 older local copy (keeping the newest 1).");
    expect(puts(requestsSince(start)).map((request) => request.path)).toEqual([
      `/${BUCKET}/shop/daily/${firstName}`,
      `/${BUCKET}/shop/monthly/${firstName}`,
      `/${BUCKET}/shop/daily/${secondName}`,
    ]);
    expect(pings(requestsSince(start))).toEqual(["/ping/test-check", "/ping/test-check"]);
  });

  it("refuses to send a backup off this computer unencrypted, or with a private key on the server", async () => {
    const out = mkdtempSync(path.join(workDir, "out-"));
    const start = bucket.requests.length;
    const noKey = await runScript(
      "backup.mjs",
      ["--out", out],
      scriptEnv({ ...bucketSettings(), BACKUP_PUBLIC_KEY: "" }),
    );
    expect(noKey.status).toBe(1);
    expect(noKey.stderr).toContain("BACKUP_PUBLIC_KEY is not, and backups only leave this computer encrypted");

    const privateKey = await runScript(
      "backup.mjs",
      ["--out", out],
      scriptEnv({ ...bucketSettings(), BACKUP_PUBLIC_KEY: keys.privateKey }),
    );
    expect(privateKey.status).toBe(1);
    expect(privateKey.stderr).toContain("BACKUP_PUBLIC_KEY holds a backup PRIVATE key");
    expect(privateKey.output).not.toContain(keys.privateKey);

    expect(puts(requestsSince(start))).toEqual([]);
    expect(pings(requestsSince(start))).toEqual(["/ping/test-check/fail", "/ping/test-check/fail"]);
    expect(readdirSync(out)).toEqual([]);
  });

  it("reports a failed pg_dump, leaves no file behind and uploads nothing", async () => {
    const out = mkdtempSync(path.join(workDir, "out-"));
    const start = bucket.requests.length;
    const missing = new URL(scriptEnv().BACKUP_DATABASE_URL!);
    missing.pathname = "/saree_test_does_not_exist";
    const run = await runScript(
      "backup.mjs",
      ["--out", out],
      scriptEnv({ ...bucketSettings(), BACKUP_DATABASE_URL: missing.toString() }),
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("saree_test_does_not_exist"); // pg_dump's own message
    expect(run.stderr).toMatch(/Backup failed: pg_dump (produced no backup|failed)/);
    expect(readdirSync(out)).toEqual([]);
    expect(puts(requestsSince(start))).toEqual([]);
    expect(pings(requestsSince(start))).toEqual(["/ping/test-check/fail"]);
  });

  it("reports a refused upload, keeps the encrypted copy, and makes the monthly copy on the next good run", async () => {
    const out = mkdtempSync(path.join(workDir, "out-"));
    const start = bucket.requests.length;
    bucket.answerWith((request) =>
      request.method === "PUT" ? { status: 403, body: s3Error("AccessDenied") } : undefined,
    );
    const refused = await runScript("backup.mjs", ["--out", out], scriptEnv(bucketSettings()));
    bucket.answerWith(undefined);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("Backup failed: the bucket refused the upload (HTTP 403 AccessDenied)");
    expect(refused.output).not.toContain("secret-test-key");
    expect(pings(requestsSince(start))).toEqual(["/ping/test-check/fail"]);
    const kept = readdirSync(out);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatch(/\.dump\.age$/);

    await new Promise((resolve) => setTimeout(resolve, 1100));
    const again = await runScript("backup.mjs", ["--out", out], scriptEnv(bucketSettings()));
    expect(again.status, again.output).toBe(0);
    expect(puts(requestsSince(start)).map((request) => request.path.split("/")[3])).toEqual([
      "daily",
      "daily",
      "monthly",
    ]);
  });

  it("without a bucket: encrypted when a public key is set, plain only when asked for", async () => {
    const out = mkdtempSync(path.join(workDir, "out-"));
    const start = bucket.requests.length;
    const encrypted = await runScript("backup.mjs", ["--out", out], scriptEnv({ BACKUP_PUBLIC_KEY: keys.publicKey }));
    expect(encrypted.status, encrypted.output).toBe(0);
    // A missing key is never a quiet unencrypted dump.
    const refused = await runScript("backup.mjs", ["--out", out], scriptEnv());
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("BACKUP_PUBLIC_KEY is not set, so this backup would not be encrypted");
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const plain = await runScript("backup.mjs", ["--out", out, "--plain"], scriptEnv());
    expect(plain.status, plain.output).toBe(0);
    expect(plain.stdout).toContain("Backup written (not encrypted)");
    const names = readdirSync(out).sort();
    expect(names).toHaveLength(2);
    expect(names.filter((name) => name.endsWith(".dump.age"))).toHaveLength(1);
    expect(names.filter((name) => name.endsWith(".dump"))).toHaveLength(1);
    expect(
      readFileSync(
        path.join(
          out,
          names.find((name) => name.endsWith(".dump"))!,
        ),
      )
        .subarray(0, 5)
        .toString(),
    ).toBe("PGDMP");
    // --no-upload skips the bucket even when it is set.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const local = await runScript("backup.mjs", ["--out", out, "--no-upload"], scriptEnv(bucketSettings()));
    expect(local.status, local.output).toBe(0);
    expect(puts(requestsSince(start))).toEqual([]);
  });
});

describe("pnpm db:restore of an encrypted backup", () => {
  it(
    "restores into the target database and gives the app user its rights there again",
    async () => {
      await shopWithOneOrder();
      const out = mkdtempSync(path.join(workDir, "out-"));
      const backup = await runScript("backup.mjs", ["--out", out], scriptEnv({ BACKUP_PUBLIC_KEY: keys.publicKey }));
      expect(backup.status, backup.output).toBe(0);
      const file = path.join(
        out,
        readdirSync(out).find((name) => name.endsWith(".dump.age"))!,
      );

      await queryAsOwner(`DROP DATABASE IF EXISTS ${TARGET_DB}`);
      await queryAsOwner(`CREATE DATABASE ${TARGET_DB}`);
      const targetUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
      targetUrl.pathname = `/${TARGET_DB}`;

      const unconfirmed = await runScript("restore.mjs", [file, "--target-url", targetUrl.toString()], scriptEnv());
      expect(unconfirmed.status).toBe(1);
      expect(unconfirmed.stderr).toContain("Re-run with --yes");

      // No key file and no terminal to paste into: it stops before touching the database.
      const noKey = await runScript("restore.mjs", [file, "--target-url", targetUrl.toString(), "--yes"], scriptEnv());
      expect(noKey.status).toBe(1);
      expect(noKey.stderr).toContain("needs an interactive terminal");

      const tempDirsBefore = restoreTempDirs();
      const restored = await runScript(
        "restore.mjs",
        [file, "--key-file", keyFile, "--target-url", targetUrl.toString(), "--yes"],
        scriptEnv(),
      );
      expect(restored.status, restored.output).toBe(0);
      expect(restored.stdout).toContain(`into ${TARGET_DB}.`);
      expect(restored.stdout).toContain("It holds 1 order, 1 customer, 1 product, 0 invoices.");
      expect(restoreTempDirs()).toEqual(tempDirsBefore);

      // The app user may read the restored rows, and is held to its limits there too.
      const appUrl = new URL(process.env.DATABASE_URL!);
      appUrl.pathname = `/${TARGET_DB}`;
      const app = new pg.Client({ connectionString: appUrl.toString() });
      await app.connect();
      try {
        const { rows } = await app.query<{ n: number }>("SELECT count(*)::int AS n FROM orders");
        expect(rows).toEqual([{ n: 1 }]);
        await expect(app.query("TRUNCATE orders")).rejects.toMatchObject({ code: "42501" });
      } finally {
        await app.end();
      }
    },
    DATABASE_TEST_TIMEOUT_MS,
  );
});
