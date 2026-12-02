import "server-only";

import { AwsClient } from "aws4fetch";

import { assertValidKey, isValidKey, type StorageProvider, type StoredObject } from "./types";

export interface S3Config {
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl: string;
  forcePathStyle: boolean;
}

const REQUEST_TIMEOUT_MS = 20_000;

/** S3-compatible storage (AWS S3, Cloudflare R2, MinIO, DigitalOcean Spaces, …) via SigV4 (aws4fetch). */
export class S3StorageProvider implements StorageProvider {
  readonly driver = "s3" as const;
  private readonly client: AwsClient;

  constructor(private readonly config: S3Config) {
    this.client = new AwsClient({
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      region: config.region,
      service: "s3",
    });
  }

  private objectUrl(key: string): string {
    assertValidKey(key);
    const encodedKey = key.split("/").map(encodeURIComponent).join("/");
    const endpoint = (this.config.endpoint ?? `https://s3.${this.config.region}.amazonaws.com`).replace(/\/+$/, "");
    if (this.config.forcePathStyle || this.config.endpoint) {
      return `${endpoint}/${this.config.bucket}/${encodedKey}`;
    }
    const url = new URL(endpoint);
    return `${url.protocol}//${this.config.bucket}.${url.host}/${encodedKey}`;
  }

  private async send(method: string, key: string, init: RequestInit = {}): Promise<Response> {
    return this.client.fetch(this.objectUrl(key), {
      ...init,
      method,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    const response = await this.send("PUT", key, {
      body: body as BodyInit,
      headers: {
        "content-type": contentType,
        "cache-control": key.startsWith("private/") ? "private, no-store" : "public, max-age=31536000, immutable",
      },
    });
    if (!response.ok) throw new Error(`S3 PUT failed with status ${response.status}`);
  }

  /** A malformed key names no object: null rather than an error (keys may come from requests). */
  async read(key: string): Promise<StoredObject | null> {
    if (!isValidKey(key)) return null;
    const response = await this.send("GET", key);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`S3 GET failed with status ${response.status}`);
    const body = new Uint8Array(await response.arrayBuffer());
    return { body, contentType: response.headers.get("content-type") ?? "application/octet-stream", size: body.byteLength };
  }

  async exists(key: string): Promise<boolean> {
    if (!isValidKey(key)) return false;
    const response = await this.send("HEAD", key);
    if (response.status === 404) return false;
    if (!response.ok) throw new Error(`S3 HEAD failed with status ${response.status}`);
    return true;
  }

  async delete(key: string): Promise<void> {
    const response = await this.send("DELETE", key);
    if (!response.ok && response.status !== 404) throw new Error(`S3 DELETE failed with status ${response.status}`);
  }

  publicUrl(key: string): string {
    assertValidKey(key);
    return `${this.config.publicBaseUrl.replace(/\/+$/, "")}/${key.split("/").map(encodeURIComponent).join("/")}`;
  }
}
