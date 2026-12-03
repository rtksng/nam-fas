import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { AwsV4Signer } from "aws4fetch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  backupFileName,
  DEFAULT_LOCAL_COPIES,
  healthcheckUrl,
  localCopiesToKeep,
  monthlyCopyDue,
  monthlyStateFile,
  objectUrl,
  offsiteConfig,
  pingHealthcheck,
  plannedUploads,
  pruneLocalCopies,
  putObject,
  recordMonthlyCopy,
  regionForEndpoint,
  retainUntil,
} from "../../scripts/db/offsite.mjs";
import { type ReceivedRequest, s3Error, startFakeS3 } from "../helpers/fake-s3";

const tmp = mkdtempSync(path.join(os.tmpdir(), "saree-offsite-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** `read` for offsiteConfig & co. from a plain object. */
const settings =
  (values: Record<string, string>) =>
  (name: string): string | null =>
    values[name] || null;

const R2 = {
  BACKUP_S3_ENDPOINT: "https://0123456789abcdef.r2.cloudflarestorage.com",
  BACKUP_S3_BUCKET: "saree-backups",
  BACKUP_S3_ACCESS_KEY_ID: "AKIDTEST",
  BACKUP_S3_SECRET_ACCESS_KEY: "secret-test-key",
};

describe("the bucket settings", () => {
  it("are off when none is set, and must be complete otherwise", () => {
    expect(offsiteConfig(settings({}))).toBeNull();
    expect(() => offsiteConfig(settings({ BACKUP_S3_BUCKET: "saree-backups" }))).toThrow(
      "The backup bucket settings are incomplete: set BACKUP_S3_ENDPOINT, BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY.",
    );
  });

  it("work out the signing region for Cloudflare R2, Backblaze B2 and AWS", () => {
    expect(offsiteConfig(settings(R2))).toEqual({
      endpoint: "https://0123456789abcdef.r2.cloudflarestorage.com",
      bucket: "saree-backups",
      accessKeyId: "AKIDTEST",
      secretAccessKey: "secret-test-key",
      region: "auto",
      prefix: "",
      objectLock: null,
    });
    expect(regionForEndpoint("https://s3.us-west-004.backblazeb2.com")).toBe("us-west-004");
    expect(regionForEndpoint("https://s3.ap-south-1.amazonaws.com")).toBe("ap-south-1");
    expect(regionForEndpoint("https://s3.amazonaws.com")).toBe("us-east-1");
    expect(regionForEndpoint("https://minio.example.com")).toBe("us-east-1");
    expect(offsiteConfig(settings({ ...R2, BACKUP_S3_REGION: "eu" }))?.region).toBe("eu");
  });

  it("refuse plain http (except to this computer) and an endpoint with a path", () => {
    expect(() => offsiteConfig(settings({ ...R2, BACKUP_S3_ENDPOINT: "http://s3.example.com" }))).toThrow(
      "BACKUP_S3_ENDPOINT must start with https://.",
    );
    expect(offsiteConfig(settings({ ...R2, BACKUP_S3_ENDPOINT: "http://127.0.0.1:9000" }))?.endpoint).toBe(
      "http://127.0.0.1:9000",
    );
    expect(() =>
      offsiteConfig(settings({ ...R2, BACKUP_S3_ENDPOINT: "https://x.r2.cloudflarestorage.com/saree-backups" })),
    ).toThrow(/only the address/);
    expect(() => offsiteConfig(settings({ ...R2, BACKUP_S3_ENDPOINT: "not a url" }))).toThrow(/not a web address/);
    expect(() => offsiteConfig(settings({ ...R2, BACKUP_S3_BUCKET: "a/b" }))).toThrow(/not a valid bucket name/);
  });

  it("tidy the folder prefix and check the object lock mode", () => {
    expect(offsiteConfig(settings({ ...R2, BACKUP_S3_PREFIX: "/shop/backups/" }))?.prefix).toBe("shop/backups/");
    expect(() => offsiteConfig(settings({ ...R2, BACKUP_S3_PREFIX: "../escape" }))).toThrow(/BACKUP_S3_PREFIX/);
    expect(() => offsiteConfig(settings({ ...R2, BACKUP_S3_PREFIX: "a b" }))).toThrow(/BACKUP_S3_PREFIX/);
    expect(offsiteConfig(settings({ ...R2, BACKUP_S3_OBJECT_LOCK: "compliance" }))?.objectLock).toBe("COMPLIANCE");
    expect(offsiteConfig(settings({ ...R2, BACKUP_S3_OBJECT_LOCK: "Governance" }))?.objectLock).toBe("GOVERNANCE");
    expect(() => offsiteConfig(settings({ ...R2, BACKUP_S3_OBJECT_LOCK: "yes" }))).toThrow(/BACKUP_S3_OBJECT_LOCK/);
  });

  it("read the local copies to keep and the health check address", () => {
    expect(localCopiesToKeep(settings({}))).toBe(DEFAULT_LOCAL_COPIES);
    expect(localCopiesToKeep(settings({ BACKUP_KEEP_LOCAL: "0" }))).toBe(0);
    expect(() => localCopiesToKeep(settings({ BACKUP_KEEP_LOCAL: "seven" }))).toThrow(/whole number/);
    expect(healthcheckUrl(settings({}))).toBeNull();
    expect(healthcheckUrl(settings({ BACKUP_HEALTHCHECK_URL: "https://hc-ping.com/abc" }))).toBe(
      "https://hc-ping.com/abc",
    );
    expect(() => healthcheckUrl(settings({ BACKUP_HEALTHCHECK_URL: "http://hc-ping.com/abc" }))).toThrow(/https/);
  });
});

describe("names in the bucket", () => {
  const at = new Date("2026-11-27T21:05:09.123Z");

  it("sort by time, and every backup goes to daily/ while the monthly one also goes to monthly/", () => {
    expect(backupFileName("saree_dev", at)).toBe("backup-saree_dev-2026-11-27T21-05-09.dump.age");
    expect(backupFileName("saree_dev", at, { encrypted: false })).toBe("backup-saree_dev-2026-11-27T21-05-09.dump");
    expect(backupFileName("weird db", at)).toBe("backup-weird_db-2026-11-27T21-05-09.dump.age");
    const config = { ...offsiteConfig(settings(R2))!, prefix: "shop/" };
    expect(plannedUploads(config, "x.dump.age", { monthly: false })).toEqual([
      { kind: "daily", key: "shop/daily/x.dump.age", retainDays: 30 },
    ]);
    expect(plannedUploads(config, "x.dump.age", { monthly: true })).toEqual([
      { kind: "daily", key: "shop/daily/x.dump.age", retainDays: 30 },
      { kind: "monthly", key: "shop/monthly/x.dump.age", retainDays: 365 },
    ]);
    expect(retainUntil(at, 30).toISOString()).toBe("2026-12-27T21:05:09.123Z");
    expect(objectUrl(config, "shop/daily/x.dump.age")).toBe(
      "https://0123456789abcdef.r2.cloudflarestorage.com/saree-backups/shop/daily/x.dump.age",
    );
  });

  it("make a monthly copy on the first backup of each month (UTC)", () => {
    const state = monthlyStateFile(tmp, "saree_dev");
    expect(path.basename(state)).toBe(".monthly-copy-saree_dev");
    expect(monthlyCopyDue(state, at)).toBe(true);
    recordMonthlyCopy(state, at);
    expect(monthlyCopyDue(state, new Date("2026-11-30T23:59:59Z"))).toBe(false);
    expect(monthlyCopyDue(state, new Date("2026-12-01T00:00:00Z"))).toBe(true);
  });

  it("keep only the newest local encrypted copies of this database", () => {
    const dir = mkdtempSync(path.join(tmp, "prune-"));
    const mine = Array.from({ length: 10 }, (_, day) =>
      backupFileName("saree_dev", new Date(Date.UTC(2026, 10, day + 1))),
    );
    const others = [
      "saree-saree_dev-2026-11-01T00-00-00.dump", // plain backups are never touched
      "saree-saree_test-2026-11-01T00-00-00.dump.age", // another database's
      "saree-saree_dev-notes.txt",
      ".monthly-copy-saree_dev",
    ];
    for (const name of [...mine, ...others]) writeFileSync(path.join(dir, name), "x");
    expect(pruneLocalCopies(dir, "saree_dev", 7)).toBe(3);
    expect(readdirSync(dir).sort()).toEqual([...mine.slice(3), ...others].sort());
    expect(pruneLocalCopies(dir, "saree_dev", 7)).toBe(0);
    expect(pruneLocalCopies(dir, "saree_dev", 0)).toBe(7);
    expect(readdirSync(dir).sort()).toEqual([...others].sort());
  });
});

describe("uploading to the bucket", () => {
  const body = Buffer.from(`age-encryption.org/v1\n${"x".repeat(200_000)}`);
  const file = path.join(tmp, "upload.dump.age");
  const integrity = {
    size: body.length,
    sha256Hex: createHash("sha256").update(body).digest("hex"),
    md5Base64: createHash("md5").update(body).digest("base64"),
  };
  let bucket: Awaited<ReturnType<typeof startFakeS3>>;
  let config: NonNullable<ReturnType<typeof offsiteConfig>>;

  beforeAll(async () => {
    writeFileSync(file, body);
    bucket = await startFakeS3();
    config = offsiteConfig(settings({ ...R2, BACKUP_S3_ENDPOINT: bucket.endpoint, BACKUP_S3_REGION: "auto" }))!;
  });
  afterAll(() => bucket.close());

  function lastRequest(): ReceivedRequest {
    return bucket.requests.at(-1)!;
  }

  /** Signs the received request again with the test key: the bucket's own check of the signature. */
  async function expectValidSignature(request: ReceivedRequest) {
    const signedHeaders = /SignedHeaders=([^,]+)/.exec(String(request.headers.authorization))![1]!.split(";");
    const headers = Object.fromEntries(
      signedHeaders.filter((name) => name !== "host").map((name) => [name, String(request.headers[name])]),
    );
    const resigned = await new AwsV4Signer({
      method: request.method,
      url: `${bucket.endpoint}${request.path}`,
      headers,
      accessKeyId: "AKIDTEST",
      secretAccessKey: "secret-test-key",
      region: "auto",
      service: "s3",
      datetime: String(request.headers["x-amz-date"]),
    }).sign();
    expect(resigned.headers.get("authorization")).toBe(request.headers.authorization);
  }

  it("streams the file in one signed PUT carrying its SHA-256 and MD5", async () => {
    bucket.answerWith(undefined);
    await putObject(config, "daily/upload.dump.age", file, { ...integrity, delaysMs: [] });
    const request = lastRequest();
    expect(request.method).toBe("PUT");
    expect(request.path).toBe("/saree-backups/daily/upload.dump.age");
    expect(request.body.equals(body)).toBe(true);
    expect(request.headers["content-length"]).toBe(String(body.length));
    expect(request.headers["transfer-encoding"]).toBeUndefined();
    expect(request.headers["content-md5"]).toBe(integrity.md5Base64);
    expect(request.headers["x-amz-content-sha256"]).toBe(integrity.sha256Hex);
    expect(request.headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDTEST\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=content-md5;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
    );
    expect(request.headers["x-amz-object-lock-mode"]).toBeUndefined();
    await expectValidSignature(request);
  });

  it("asks the bucket to lock the copy when object lock is on", async () => {
    const lockUntil = new Date("2027-11-27T21:00:00Z");
    await putObject({ ...config, objectLock: "COMPLIANCE" }, "monthly/upload.dump.age", file, {
      ...integrity,
      retainUntil: lockUntil,
      delaysMs: [],
    });
    const request = lastRequest();
    expect(request.headers["x-amz-object-lock-mode"]).toBe("COMPLIANCE");
    expect(request.headers["x-amz-object-lock-retain-until-date"]).toBe("2027-11-27T21:00:00.000Z");
    expect(String(request.headers.authorization)).toContain(
      "x-amz-object-lock-mode;x-amz-object-lock-retain-until-date",
    );
    await expectValidSignature(request);
  });

  it("tries again after server errors and damaged copies, but not after a refusal", async () => {
    const log: string[] = [];
    const before = bucket.requests.length;
    bucket.answerWith((_request, index) =>
      index === before
        ? { status: 503 }
        : index === before + 1
          ? { status: 400, body: s3Error("BadDigest") }
          : undefined,
    );
    await putObject(config, "daily/upload.dump.age", file, {
      ...integrity,
      delaysMs: [0, 0],
      log: (line: string) => log.push(line),
    });
    expect(bucket.requests.length - before).toBe(3);
    expect(log).toEqual([
      "Upload of daily/upload.dump.age failed (the bucket refused the upload (HTTP 503)); trying again in 0 s.",
      "Upload of daily/upload.dump.age failed (the bucket refused the upload (HTTP 400 BadDigest)); trying again in 0 s.",
    ]);

    const refusedAt = bucket.requests.length;
    bucket.answerWith(() => ({ status: 403, body: s3Error("AccessDenied") }));
    await expect(putObject(config, "daily/upload.dump.age", file, { ...integrity, delaysMs: [0, 0] })).rejects.toThrow(
      "the bucket refused the upload (HTTP 403 AccessDenied): check BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY, and that this key may add files to the bucket",
    );
    expect(bucket.requests.length - refusedAt).toBe(1);

    bucket.answerWith(() => ({ status: 404, body: s3Error("NoSuchBucket") }));
    await expect(putObject(config, "daily/upload.dump.age", file, { ...integrity, delaysMs: [] })).rejects.toThrow(
      /HTTP 404 NoSuchBucket\): there is no bucket with this name/,
    );
    bucket.answerWith(() => ({ status: 400, body: s3Error("InvalidRequest") }));
    await expect(
      putObject({ ...config, objectLock: "GOVERNANCE" }, "daily/upload.dump.age", file, {
        ...integrity,
        retainUntil: new Date(),
        delaysMs: [],
      }),
    ).rejects.toThrow(/must have object lock turned on/);
    bucket.answerWith(undefined);
  });

  it("reports a bucket it cannot reach, after trying again", async () => {
    const closed = await startFakeS3();
    await closed.close();
    const unreachable = { ...config, endpoint: closed.endpoint };
    const log: string[] = [];
    await expect(
      putObject(unreachable, "daily/upload.dump.age", file, {
        ...integrity,
        delaysMs: [0],
        log: (line: string) => log.push(line),
      }),
    ).rejects.toThrow("could not reach the bucket (ECONNREFUSED)");
    expect(log).toHaveLength(1);
    expect(existsSync(file)).toBe(true);
  }, 20_000);
});

describe("the health check ping", () => {
  it("calls the address on success and …/fail on failure, with a short message", async () => {
    const service = await startFakeS3();
    try {
      await pingHealthcheck(`${service.endpoint}/ping/abc-123`, { ok: true, message: "Backup x copied off-site" });
      await pingHealthcheck(`${service.endpoint}/ping/abc-123/`, { ok: false, message: "Backup failed: y" });
      expect(service.requests.map((request) => [request.method, request.path, request.body.toString()])).toEqual([
        ["POST", "/ping/abc-123", "Backup x copied off-site"],
        ["POST", "/ping/abc-123/fail", "Backup failed: y"],
      ]);

      const log: string[] = [];
      service.answerWith(() => ({ status: 404 }));
      await pingHealthcheck(`${service.endpoint}/ping/abc-123`, {
        ok: true,
        message: "m",
        log: (line: string) => log.push(line),
      });
      expect(log).toEqual(["The health check service refused the ping (HTTP 404)."]);
    } finally {
      await service.close();
    }
    const closed = await startFakeS3();
    await closed.close();
    const log: string[] = [];
    await pingHealthcheck(`${closed.endpoint}/ping/abc-123`, {
      ok: true,
      message: "m",
      log: (line: string) => log.push(line),
    });
    expect(log).toEqual(["Could not reach the health check service (ECONNREFUSED)."]);
    await pingHealthcheck(null, { ok: true, message: "nothing happens" });
  }, 20_000);
});
