/**
 * Off-site copies of the encrypted backups in an S3-compatible bucket (Cloudflare R2, Backblaze B2,
 * AWS S3, …). The backup job only ever ADDS files: it never lists, reads, replaces or deletes. So its
 * access key needs no more than that, and the bucket's own rules decide how long copies are kept and
 * stop anyone deleting them early (bucket lock / object lock, lifecycle rules). See
 * docs/operations.md#off-site-backups.
 *
 * Layout in the bucket (after BACKUP_S3_PREFIX, if set):
 *   daily/backup-<db>-<UTC time>.dump.age     every backup               kept 30 days
 *   monthly/backup-<db>-<UTC time>.dump.age   the first backup each month (UTC)  kept 365 days
 */
import { createReadStream, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

import { AwsV4Signer } from "aws4fetch";

/** How long each kind of copy is kept: 30 daily and 12 monthly copies (docs/security-plan.md 3.3). */
export const RETENTION_DAYS = { daily: 30, monthly: 365 };
export const DEFAULT_LOCAL_COPIES = 7;

/** Every setting the backup job reads besides the database URLs (tests blank them all). */
export const BACKUP_ENV_KEYS = [
  "BACKUP_PUBLIC_KEY",
  "BACKUP_S3_ENDPOINT",
  "BACKUP_S3_BUCKET",
  "BACKUP_S3_ACCESS_KEY_ID",
  "BACKUP_S3_SECRET_ACCESS_KEY",
  "BACKUP_S3_REGION",
  "BACKUP_S3_PREFIX",
  "BACKUP_S3_OBJECT_LOCK",
  "BACKUP_KEEP_LOCAL",
  "BACKUP_HEALTHCHECK_URL",
  "BACKUP_PRIVATE_KEY_FILE",
];

/** S3's limit for a single upload. */
const MAX_UPLOAD_BYTES = 5 * 1024 ** 3;
const UPLOAD_TIMEOUT_MS = 30 * 60_000;
const PING_TIMEOUT_MS = 15_000;
export const UPLOAD_RETRY_DELAYS_MS = [10_000, 60_000];
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** A missing or wrong backup setting, explained for the shop owner. */
export class OffsiteConfigError extends Error {
  name = "OffsiteConfigError";
}

/** An upload the bucket refused, or that could not reach it; `retry` = worth trying again. */
export class UploadError extends Error {
  name = "UploadError";
  constructor(message, { retry }) {
    super(message);
    this.retry = retry;
  }
}

/** A URL setting that must use https (plain http only to this computer, for tests). */
function webAddress(name, value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new OffsiteConfigError(`${name} is not a web address.`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname))) {
    throw new OffsiteConfigError(`${name} must start with https://.`);
  }
  return url;
}

/** The region to sign requests with, when BACKUP_S3_REGION is not set. */
export function regionForEndpoint(endpoint) {
  const host = new URL(endpoint).hostname;
  if (host.endsWith(".r2.cloudflarestorage.com")) return "auto";
  const b2 = /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/.exec(host);
  if (b2) return b2[1];
  const aws = /^s3[.-]([a-z0-9-]+)\.amazonaws\.com$/.exec(host);
  if (aws && aws[1] !== "external-1") return aws[1];
  return "us-east-1";
}

function normalizePrefix(value) {
  if (!value) return "";
  const prefix = value.replace(/^\/+|\/+$/g, "");
  if (!/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(prefix) || prefix.split("/").some((part) => /^\.+$/.test(part))) {
    throw new OffsiteConfigError("BACKUP_S3_PREFIX may only use letters, numbers, -, _, . and / between folder names.");
  }
  return `${prefix}/`;
}

function objectLockMode(value) {
  if (!value) return null;
  const mode = value.toUpperCase();
  if (mode !== "GOVERNANCE" && mode !== "COMPLIANCE") {
    throw new OffsiteConfigError('BACKUP_S3_OBJECT_LOCK must be empty, "governance" or "compliance".');
  }
  return mode;
}

/**
 * The bucket settings (BACKUP_S3_*), or null when none is set. `read(name)` returns a setting or null.
 * Throws when they are incomplete or unsafe.
 */
export function offsiteConfig(read) {
  const value = (name) => read(name)?.trim() || null;
  const required = {
    endpoint: "BACKUP_S3_ENDPOINT",
    bucket: "BACKUP_S3_BUCKET",
    accessKeyId: "BACKUP_S3_ACCESS_KEY_ID",
    secretAccessKey: "BACKUP_S3_SECRET_ACCESS_KEY",
  };
  const settings = Object.fromEntries(Object.entries(required).map(([field, name]) => [field, value(name)]));
  const missing = Object.entries(required)
    .filter(([field]) => !settings[field])
    .map(([, name]) => name);
  if (missing.length === Object.keys(required).length) return null;
  if (missing.length > 0) {
    throw new OffsiteConfigError(`The backup bucket settings are incomplete: set ${missing.join(", ")}.`);
  }
  const endpoint = webAddress("BACKUP_S3_ENDPOINT", settings.endpoint);
  if (endpoint.pathname !== "/" || endpoint.search) {
    throw new OffsiteConfigError(
      "BACKUP_S3_ENDPOINT must be only the address, such as https://<account id>.r2.cloudflarestorage.com (no bucket name or folder).",
    );
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]{1,61}[A-Za-z0-9]$/.test(settings.bucket)) {
    throw new OffsiteConfigError("BACKUP_S3_BUCKET is not a valid bucket name.");
  }
  return {
    endpoint: endpoint.origin,
    bucket: settings.bucket,
    accessKeyId: settings.accessKeyId,
    secretAccessKey: settings.secretAccessKey,
    region: value("BACKUP_S3_REGION") ?? regionForEndpoint(endpoint.origin),
    prefix: normalizePrefix(value("BACKUP_S3_PREFIX")),
    objectLock: objectLockMode(value("BACKUP_S3_OBJECT_LOCK")),
  };
}

/** BACKUP_KEEP_LOCAL: how many encrypted copies stay on this computer after a successful upload. */
export function localCopiesToKeep(read) {
  const value = read("BACKUP_KEEP_LOCAL")?.trim();
  if (!value) return DEFAULT_LOCAL_COPIES;
  if (!/^\d{1,4}$/.test(value)) throw new OffsiteConfigError("BACKUP_KEEP_LOCAL must be a whole number, such as 7.");
  return Number(value);
}

/** BACKUP_HEALTHCHECK_URL, checked; null when not set. */
export function healthcheckUrl(read) {
  const value = read("BACKUP_HEALTHCHECK_URL")?.trim();
  return value ? webAddress("BACKUP_HEALTHCHECK_URL", value).toString() : null;
}

/** How every backup file's name starts: neutral, as it shows in the hosting logs and the bucket. */
export const BACKUP_FILE_PREFIX = "backup-";

/** `backup-<db>-<UTC time>.dump.age` (or `.dump` when not encrypted); sorts by time. */
export function backupFileName(database, at, { encrypted = true } = {}) {
  const stamp = at.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const name = database.replace(/[^A-Za-z0-9_-]/g, "_");
  return `${BACKUP_FILE_PREFIX}${name}-${stamp}.dump${encrypted ? ".age" : ""}`;
}

/** Where the bucket's objects go for one backup: daily, plus monthly when it is due. */
export function plannedUploads(config, fileName, { monthly }) {
  const uploads = [{ kind: "daily", key: `${config.prefix}daily/${fileName}`, retainDays: RETENTION_DAYS.daily }];
  if (monthly) {
    uploads.push({ kind: "monthly", key: `${config.prefix}monthly/${fileName}`, retainDays: RETENTION_DAYS.monthly });
  }
  return uploads;
}

export function retainUntil(at, days) {
  return new Date(at.getTime() + days * 86_400_000);
}

/** The object's address (path style: endpoint/bucket/key). */
export function objectUrl(config, key) {
  const encodedKey = key.split("/").map(encodeURIComponent).join("/");
  return `${config.endpoint}/${encodeURIComponent(config.bucket)}/${encodedKey}`;
}

const ACCESS_HINT =
  "check BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY, and that this key may add files to the bucket";
const HINTS = {
  AccessDenied: ACCESS_HINT,
  InvalidAccessKeyId: ACCESS_HINT,
  SignatureDoesNotMatch: ACCESS_HINT,
  InvalidToken: ACCESS_HINT,
  Unauthorized: ACCESS_HINT,
  NoSuchBucket: "there is no bucket with this name at this address: check BACKUP_S3_BUCKET and BACKUP_S3_ENDPOINT",
  RequestTimeTooSkewed: "this computer's clock is wrong: turn on automatic time setting (NTP)",
  ObjectLockedByBucketPolicy: "a locked copy with the same name is already in the bucket",
  EntityTooLarge: "the file is larger than the bucket accepts in one upload",
};
const RETRY_CODES = new Set([
  "RequestTimeout",
  "BadDigest",
  "XAmzContentSHA256Mismatch",
  "SlowDown",
  "InternalError",
  "ServiceUnavailable",
]);

/** The owner-facing error for a refused upload (the S3 error code from the XML body, with a hint). */
async function refusedUpload(response, config) {
  const text = await response.text().catch(() => "");
  const code = /<Code>([^<]{1,100})<\/Code>/.exec(text)?.[1] ?? "";
  let hint = HINTS[code] ?? (response.status === 403 ? ACCESS_HINT : response.status === 404 ? HINTS.NoSuchBucket : "");
  if (!hint && response.status === 400 && config.objectLock) {
    hint =
      "with BACKUP_S3_OBJECT_LOCK set, the bucket must have object lock turned on (on Cloudflare R2, leave it empty and use bucket lock rules)";
  }
  const retry = response.status >= 500 || response.status === 429 || RETRY_CODES.has(code);
  return new UploadError(
    `the bucket refused the upload (HTTP ${response.status}${code ? ` ${code}` : ""})${hint ? `: ${hint}` : ""}`,
    {
      retry,
    },
  );
}

function unreachable(error) {
  const cause = error?.cause?.code ?? error?.cause?.name ?? error?.name ?? "";
  if (error?.name === "TimeoutError") return new UploadError("the upload took too long", { retry: true });
  const hint = cause === "ENOTFOUND" ? ": check BACKUP_S3_ENDPOINT" : "";
  return new UploadError(`could not reach the bucket${cause ? ` (${cause})` : ""}${hint}`, { retry: true });
}

/**
 * @typedef {{ endpoint: string, bucket: string, accessKeyId: string, secretAccessKey: string,
 *   region: string, prefix: string, objectLock: string | null }} OffsiteConfig
 */

/**
 * Uploads a file to the bucket in one signed PUT, streamed from disk. The request carries the file's
 * SHA-256 (part of the signature) and MD5, so the bucket refuses a copy damaged on the way. Network
 * errors, server errors and damaged copies are tried again (after 10 s, then 60 s); refusals are not.
 *
 * @param {OffsiteConfig} config
 * @param {string} key
 * @param {string} file
 * @param {{ size: number, sha256Hex: string, md5Base64: string, retainUntil?: Date | null,
 *   fetchImpl?: typeof fetch, delaysMs?: number[], log?: (line: string) => void }} options
 * @returns {Promise<void>}
 */
export async function putObject(
  config,
  key,
  file,
  {
    size,
    sha256Hex,
    md5Base64,
    retainUntil: lockUntil = null,
    fetchImpl = fetch,
    delaysMs = UPLOAD_RETRY_DELAYS_MS,
    log,
  },
) {
  if (size > MAX_UPLOAD_BYTES) {
    throw new UploadError("the encrypted backup is larger than 5 GiB, the most one upload can take", { retry: false });
  }
  const url = objectUrl(config, key);
  let lastError;
  for (let attempt = 0; attempt <= delaysMs.length; attempt += 1) {
    if (attempt > 0) {
      log?.(`Upload of ${key} failed (${lastError.message}); trying again in ${delaysMs[attempt - 1] / 1000} s.`);
      await sleep(delaysMs[attempt - 1]);
    }
    const headers = {
      "content-type": "application/octet-stream",
      "content-md5": md5Base64,
      "x-amz-content-sha256": sha256Hex,
    };
    if (config.objectLock && lockUntil) {
      headers["x-amz-object-lock-mode"] = config.objectLock;
      headers["x-amz-object-lock-retain-until-date"] = lockUntil.toISOString();
    }
    const signed = await new AwsV4Signer({
      method: "PUT",
      url,
      headers,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      region: config.region,
      service: "s3",
    }).sign();
    signed.headers.set("content-length", String(size));
    const source = createReadStream(file);
    try {
      const response = await fetchImpl(signed.url.toString(), {
        method: "PUT",
        headers: signed.headers,
        body: Readable.toWeb(source),
        duplex: "half",
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      });
      if (response.ok) {
        await response.body?.cancel();
        return;
      }
      lastError = await refusedUpload(response, config);
    } catch (error) {
      lastError = error instanceof UploadError ? error : unreachable(error);
    } finally {
      source.destroy();
    }
    if (!lastError.retry) break;
  }
  throw lastError;
}

/** The file that remembers the month of the last monthly copy (next to the local backups). */
export function monthlyStateFile(dir, database) {
  return path.join(dir, `.monthly-copy-${database.replace(/[^A-Za-z0-9_-]/g, "_")}`);
}

/** A monthly copy is due on the first successful backup of each month (UTC). */
export function monthlyCopyDue(stateFile, at) {
  try {
    return readFileSync(stateFile, "utf8").trim() !== at.toISOString().slice(0, 7);
  } catch {
    return true;
  }
}

export function recordMonthlyCopy(stateFile, at) {
  writeFileSync(stateFile, `${at.toISOString().slice(0, 7)}\n`, { mode: 0o600 });
}

/** Keeps only the newest `keep` encrypted backups of this database in the folder; returns how many went. */
export function pruneLocalCopies(dir, database, keep) {
  const name = database.replace(/[^A-Za-z0-9_-]/g, "_");
  const start = `${BACKUP_FILE_PREFIX}${name}-`;
  const files = readdirSync(dir)
    .filter(
      (file) =>
        file.startsWith(start) && /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.dump\.age$/.test(file.slice(start.length)),
    )
    .sort();
  const old = files.slice(0, Math.max(0, files.length - keep));
  for (const file of old) rmSync(path.join(dir, file), { force: true });
  return old.length;
}

/**
 * Tells the health check service (healthchecks.io style) how the run went: the URL itself on success,
 * `<url>/fail` on failure, with a one-line message. A failed ping is reported but never fails a backup.
 *
 * @param {string | null} url
 * @param {{ ok: boolean, message: string, fetchImpl?: typeof fetch, log?: (line: string) => void }} options
 * @returns {Promise<void>}
 */
export async function pingHealthcheck(url, { ok, message, fetchImpl = fetch, log }) {
  if (!url) return;
  const target = new URL(url);
  if (!ok) target.pathname = `${target.pathname.replace(/\/+$/, "")}/fail`;
  try {
    const response = await fetchImpl(target.toString(), {
      method: "POST",
      headers: { "content-type": "text/plain; charset=utf-8" },
      body: message.slice(0, 2000),
      signal: AbortSignal.timeout(PING_TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (!response.ok) log?.(`The health check service refused the ping (HTTP ${response.status}).`);
  } catch (error) {
    log?.(`Could not reach the health check service (${error?.cause?.code ?? error?.name ?? "error"}).`);
  }
}
