import { afterEach, describe, expect, it } from "vitest";

import { resetEnvCache } from "@/config/env";
import { readBodyBytes } from "@/lib/api/body";
import {
  createLoginDeviceToken,
  LOGIN_DEVICE_COOKIE,
  loginDeviceTokenFromHeaders,
  verifyLoginDeviceToken,
} from "@/lib/auth/login-device";
import { ForbiddenError, PayloadTooLargeError } from "@/lib/errors";
import { getClientIp, ipRateLimitKey } from "@/lib/security/request";

const ORIGINAL_ENV = { ...process.env };

function setEnv(values: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvCache();
}

afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in ORIGINAL_ENV)) delete process.env[key];
  Object.assign(process.env, ORIGINAL_ENV);
  resetEnvCache();
});

describe("getClientIp", () => {
  it("takes the entry TRUSTED_PROXY_HOPS places from the right of X-Forwarded-For", () => {
    // nginx appends the real address after whatever the client sent.
    const headers = new Headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.9" });
    expect(getClientIp(headers)).toBe("203.0.113.9");
    setEnv({ TRUSTED_PROXY_HOPS: "2" });
    expect(getClientIp(headers)).toBe("6.6.6.6");
    expect(getClientIp(new Headers({ "x-forwarded-for": "198.51.100.4" }))).toBe("198.51.100.4");
  });

  it("uses CF-Connecting-IP only when the app is configured to be behind Cloudflare", () => {
    const headers = new Headers({ "cf-connecting-ip": "6.6.6.6", "x-forwarded-for": "203.0.113.9" });
    expect(getClientIp(headers)).toBe("203.0.113.9");
    setEnv({ TRUST_CF_CONNECTING_IP: "true" });
    expect(getClientIp(headers)).toBe("6.6.6.6");
  });

  it("falls back to X-Real-IP, then to unknown", () => {
    expect(getClientIp(new Headers({ "x-real-ip": "192.0.2.7" }))).toBe("192.0.2.7");
    expect(getClientIp(new Headers())).toBe("unknown");
  });
});

describe("ipRateLimitKey", () => {
  it("keeps IPv4 addresses and unwraps IPv4-mapped IPv6", () => {
    expect(ipRateLimitKey("203.0.113.5")).toBe("203.0.113.5");
    expect(ipRateLimitKey("::ffff:192.0.2.1")).toBe("192.0.2.1");
  });

  it("groups IPv6 addresses by their /64 network", () => {
    expect(ipRateLimitKey("2001:db8:abcd:12:1:2:3:4")).toBe("2001:db8:abcd:12::/64");
    expect(ipRateLimitKey("2001:DB8:ABCD:12:ffff::9")).toBe("2001:db8:abcd:12::/64");
    expect(ipRateLimitKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(ipRateLimitKey("2001:0db8:0000:0012::")).toBe("2001:db8:0:12::/64");
    expect(ipRateLimitKey("[2001:db8::1]")).toBe("2001:db8:0:0::/64");
    expect(ipRateLimitKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(ipRateLimitKey("64:ff9b::192.0.2.1")).toBe("64:ff9b:0:0::/64");
    expect(ipRateLimitKey("::1")).toBe("0:0:0:0::/64");
  });

  it("leaves anything that is not an IP address unchanged", () => {
    expect(ipRateLimitKey("unknown")).toBe("unknown");
  });
});

describe("known-device cookie", () => {
  it("verifies its own tokens and keeps the device id", () => {
    const { deviceId, token } = createLoginDeviceToken();
    expect(deviceId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(verifyLoginDeviceToken(token)).toBe(deviceId);
    expect(verifyLoginDeviceToken(createLoginDeviceToken(deviceId).token)).toBe(deviceId);
  });

  it("rejects forged, malformed and foreign tokens", () => {
    const { deviceId, token } = createLoginDeviceToken();
    const signature = token.split(".")[1]!;
    const tampered = `${signature.slice(0, -1)}${signature.endsWith("A") ? "B" : "A"}`;
    expect(verifyLoginDeviceToken(`${deviceId}.${tampered}`)).toBeNull();
    expect(verifyLoginDeviceToken(`AAAAAAAAAAAAAAAAAAAAAA.${signature}`)).toBeNull();
    expect(verifyLoginDeviceToken(deviceId)).toBeNull();
    expect(verifyLoginDeviceToken(`${token}.extra`)).toBeNull();
    expect(verifyLoginDeviceToken("")).toBeNull();
    expect(verifyLoginDeviceToken(undefined)).toBeNull();
    setEnv({ AUTH_SECRET: "another-secret-another-secret-another-secret" });
    expect(verifyLoginDeviceToken(token)).toBeNull();
  });

  it("reads the cookie from a Cookie header", () => {
    const { token } = createLoginDeviceToken();
    const headers = new Headers({ cookie: `other=1; ${LOGIN_DEVICE_COOKIE}=${encodeURIComponent(token)}; x=2` });
    expect(loginDeviceTokenFromHeaders(headers)).toBe(token);
    expect(loginDeviceTokenFromHeaders(new Headers({ cookie: "other=1" }))).toBeNull();
    expect(loginDeviceTokenFromHeaders(new Headers({ cookie: `${LOGIN_DEVICE_COOKIE}=%E0%A4%A` }))).toBeNull();
    expect(loginDeviceTokenFromHeaders(new Headers())).toBeNull();
  });
});

describe("readBodyBytes", () => {
  function streamed(chunks: number[], headers: Record<string, string> = {}): Request {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const size of chunks) controller.enqueue(new Uint8Array(size).fill(97));
        controller.close();
      },
    });
    return new Request("http://localhost/upload", {
      method: "POST",
      body: stream,
      headers,
      duplex: "half",
    } as RequestInit);
  }

  it("returns the whole body when it fits", async () => {
    const bytes = await readBodyBytes(streamed([3, 4]), 10);
    expect(new TextDecoder().decode(bytes)).toBe("aaaaaaa");
    expect((await readBodyBytes(new Request("http://localhost/x"), 10)).byteLength).toBe(0);
  });

  it("stops as soon as more bytes arrive than allowed, whatever Content-Length claims", async () => {
    await expect(readBodyBytes(streamed([6, 6, 6]), 10)).rejects.toBeInstanceOf(PayloadTooLargeError);
    await expect(readBodyBytes(streamed([1], { "content-length": "11" }), 10)).rejects.toBeInstanceOf(
      PayloadTooLargeError,
    );
  });
});

describe("production environment checks", () => {
  const production = {
    NODE_ENV: "production",
    AUTH_SECRET: "x".repeat(64),
    APP_URL: "https://shop.example.in",
    AUTH_URL: "https://shop.example.in",
    ADMIN_TOTP_KEY: Buffer.alloc(32, 7).toString("base64url"),
  };

  async function envProblems(values: Record<string, string | undefined>): Promise<string> {
    setEnv({ ...production, ...values });
    const { getEnv } = await import("@/config/env");
    try {
      getEnv();
      return "";
    } catch (error) {
      return (error as Error).message;
    }
  }

  it("accepts a complete https configuration and plain http on localhost", async () => {
    expect(await envProblems({})).toBe("");
    expect(await envProblems({ APP_URL: "http://localhost:3100", AUTH_URL: "http://localhost:3100" })).toBe("");
  });

  it("rejects insecure or mismatched public addresses", async () => {
    expect(await envProblems({ APP_URL: "http://shop.example.in", AUTH_URL: "http://shop.example.in" })).toMatch(
      /APP_URL: APP_URL must be an https/,
    );
    expect(await envProblems({ AUTH_URL: undefined })).toMatch(/AUTH_URL: AUTH_URL is required/);
    expect(await envProblems({ AUTH_URL: "https://other.example.in" })).toMatch(
      /AUTH_URL: AUTH_URL must have the same origin/,
    );
  });

  it("requires a 32-byte ADMIN_TOTP_KEY for the two-step sign-in secret", async () => {
    expect(await envProblems({ ADMIN_TOTP_KEY: undefined })).toMatch(/ADMIN_TOTP_KEY: ADMIN_TOTP_KEY is required/);
    expect(await envProblems({ ADMIN_TOTP_KEY: "" })).toMatch(/ADMIN_TOTP_KEY is required/);
    expect(await envProblems({ ADMIN_TOTP_KEY: "too-short" })).toMatch(/ADMIN_TOTP_KEY must be 32 random bytes/);
    expect(await envProblems({ ADMIN_TOTP_KEY: Buffer.alloc(31, 7).toString("base64") })).toMatch(
      /ADMIN_TOTP_KEY must be 32 random bytes/,
    );
    // Standard base64 (with padding) works as well as base64url.
    expect(await envProblems({ ADMIN_TOTP_KEY: Buffer.alloc(32, 250).toString("base64") })).toBe("");
  });

  it("rejects weak secrets and an http courier API", async () => {
    expect(await envProblems({ AUTH_SECRET: "y".repeat(40) })).toMatch(/AUTH_SECRET: AUTH_SECRET must be at least 43/);
    expect(await envProblems({ AUTH_SECRET: "CHANGE_ME_TO_A_RANDOM_48_BYTE_SECRET_PLEASE_NOW" })).toMatch(
      /placeholder/,
    );
    expect(await envProblems({ DELHIVERY_WEBHOOK_SECRET: "short" })).toMatch(/DELHIVERY_WEBHOOK_SECRET/);
    expect(await envProblems({ DELHIVERY_BASE_URL: "http://track.delhivery.com" })).toMatch(/DELHIVERY_BASE_URL/);
  });

  // The shop app (docs/storefront-plan.md §2): internet-facing, so it holds none of the admin's secrets.
  const store = {
    APP_SURFACE: "store",
    STORE_URL: "https://www.example.in",
    APP_URL: "https://admin.example.in",
    AUTH_SECRET: undefined,
    AUTH_URL: undefined,
    ADMIN_TOTP_KEY: undefined,
    SMTP_PASSWORD: undefined,
    BREVO_API_KEY: undefined,
    DELHIVERY_API_TOKEN: undefined,
    MIGRATION_DATABASE_URL: undefined,
    BETTER_AUTH_SECRET: "c".repeat(64),
    TURNSTILE_SECRET_KEY: "0x4AAAAAAAtestsecret",
    TURNSTILE_SITE_KEY: "0x4AAAAAAAtestsitekey",
  };

  it("keeps the setup and backup jobs' settings out of running apps, and every address on https", async () => {
    // Never in any running app: the setup password, the superuser's URL, the backup decryption key.
    for (const key of ["ADMIN_PASSWORD", "DB_ADMIN_URL", "BACKUP_PRIVATE_KEY_FILE"]) {
      expect(await envProblems({ [key]: "x".repeat(20) }), key).toMatch(
        new RegExp(`${key}: ${key} belongs to a setup or backup job`),
      );
    }
    // The backup job's logins: never in the shop app.
    for (const key of ["BACKUP_DATABASE_URL", "BACKUP_S3_ACCESS_KEY_ID", "BACKUP_S3_SECRET_ACCESS_KEY"]) {
      expect(await envProblems({ ...store, [key]: "x".repeat(20) }), key).toMatch(/belongs to a setup or backup job/);
    }
    // One app for both may not also answer as a separate shop address.
    expect(await envProblems({ APP_SURFACE: "all", STORE_URL: "https://www.example.in" })).toMatch(
      /APP_SURFACE: With a separate shop address/,
    );
    expect(
      await envProblems({ ...store, STORAGE_DRIVER: "s3", S3_PUBLIC_BASE_URL: "http://images.example.in" }),
    ).toMatch(/S3_PUBLIC_BASE_URL must be an https/);
  });

  it("gives the shop app its own customer sign-in secrets, and keeps them off the admin app", async () => {
    expect(await envProblems({ ...store, BETTER_AUTH_SECRET: undefined })).toMatch(
      /BETTER_AUTH_SECRET: BETTER_AUTH_SECRET is required for the shop app/,
    );
    expect(await envProblems({ ...store, BETTER_AUTH_SECRET: "c".repeat(40) })).toMatch(/at least 43 characters/);
    expect(await envProblems({ ...store, TURNSTILE_SECRET_KEY: undefined })).toMatch(
      /TURNSTILE_SECRET_KEY: TURNSTILE_SECRET_KEY is required in production/,
    );
    expect(await envProblems({ ...store, GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com" })).toMatch(
      /Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/,
    );
    // The website shows the bot check with the site key: the secret alone would refuse every sign-in.
    expect(await envProblems({ ...store, TURNSTILE_SITE_KEY: undefined })).toMatch(
      /TURNSTILE_SITE_KEY: TURNSTILE_SITE_KEY is needed with TURNSTILE_SECRET_KEY/,
    );
    expect(
      await envProblems({
        ...store,
        GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com",
        GOOGLE_CLIENT_SECRET: "g".repeat(24),
      }),
    ).toBe("");
    for (const key of ["BETTER_AUTH_SECRET", "GOOGLE_CLIENT_SECRET", "TURNSTILE_SECRET_KEY"]) {
      const problems = await envProblems({
        APP_SURFACE: "admin",
        STORE_URL: "https://www.example.in",
        [key]: "s".repeat(64),
      });
      expect(problems, key).toMatch(new RegExp(`${key}: ${key} belongs to the shop app only`));
    }
  });

  it("runs the shop app without any admin secret, on its own https address", async () => {
    expect(await envProblems(store)).toBe("");
    expect(await envProblems({ ...store, STORE_URL: undefined })).toMatch(/STORE_URL: STORE_URL is required/);
    expect(await envProblems({ ...store, STORE_URL: "http://www.example.in" })).toMatch(
      /STORE_URL: STORE_URL must be an https/,
    );
    expect(await envProblems({ ...store, STORE_URL: "https://admin.example.in/" })).toMatch(
      /STORE_URL and APP_URL must be different addresses/,
    );
  });

  it("refuses every admin secret in the shop app's environment", async () => {
    const secrets: Record<string, string> = {
      AUTH_SECRET: "x".repeat(64),
      ADMIN_TOTP_KEY: Buffer.alloc(32, 7).toString("base64url"),
      SMTP_PASSWORD: "an-app-password",
      BREVO_API_KEY: "xkeysib-a-brevo-key",
      DELHIVERY_API_TOKEN: "a-delhivery-token",
      MIGRATION_DATABASE_URL: "postgresql://saree_owner:x@db.internal:5432/saree",
      S3_ACCESS_KEY_ID: "AKIAEXAMPLE",
      S3_SECRET_ACCESS_KEY: "a-bucket-secret",
      RAZORPAY_KEY_SECRET: "a-razorpay-key-secret",
    };
    for (const [key, value] of Object.entries(secrets)) {
      expect(await envProblems({ ...store, [key]: value }), key).toMatch(
        new RegExp(`${key}: ${key} belongs to the admin app only`),
      );
    }
  });

  it("sends through Brevo from the admin app with its key, while the shop app only needs the sender", async () => {
    expect(await envProblems({ EMAIL_PROVIDER: "brevo", EMAIL_FROM: "Shop <shop@example.com>" })).toMatch(
      /BREVO_API_KEY: BREVO_API_KEY is needed with EMAIL_PROVIDER="brevo"/,
    );
    expect(
      await envProblems({
        EMAIL_PROVIDER: "brevo",
        BREVO_API_KEY: "xkeysib-key",
        EMAIL_FROM: "Shop <shop@example.com>",
      }),
    ).toBe("");
    expect(await envProblems({ EMAIL_PROVIDER: "mailgun" })).toMatch(/EMAIL_PROVIDER/);
    expect(await envProblems({ ...store, EMAIL_PROVIDER: "brevo", EMAIL_FROM: "Shop <shop@example.com>" })).toBe("");
    const { isEmailSetUp, getEnv } = await import("@/config/env");
    expect(isEmailSetUp(getEnv())).toBe(true);
  });

  it("lets the shop app take online payments with Razorpay's key id and webhook secret alone", async () => {
    const razorpay = { RAZORPAY_KEY_ID: "rzp_live_Abcdefgh12345678", RAZORPAY_WEBHOOK_SECRET: "w".repeat(40) };
    expect(await envProblems({ ...store, ...razorpay })).toBe("");
    expect(
      await envProblems({ ...store, RAZORPAY_KEY_ID: undefined, RAZORPAY_WEBHOOK_SECRET: "w".repeat(40) }),
    ).toMatch(/RAZORPAY_WEBHOOK_SECRET needs RAZORPAY_KEY_ID too/);
    setEnv({ ...production, ...store, ...razorpay });
    const { getRazorpayCheckoutConfig, getRazorpayConfig } = await import("@/lib/payments/razorpay");
    expect(getRazorpayCheckoutConfig()).toEqual({
      keyId: razorpay.RAZORPAY_KEY_ID,
      webhookSecret: razorpay.RAZORPAY_WEBHOOK_SECRET,
      mode: "live",
    });
    // Nothing here can call Razorpay's API (refunds, payments).
    expect(getRazorpayConfig()).toBeNull();
    // The admin app (and one app for both) needs the pair, as before.
    expect(
      await envProblems({ ...razorpay, APP_SURFACE: "admin", STORE_URL: undefined, RAZORPAY_KEY_SECRET: undefined }),
    ).toMatch(/Set both RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET/);
  });

  it("checks the Cloudflare Access settings of the admin app", async () => {
    const access = { CF_ACCESS_TEAM_DOMAIN: "https://saree-shop.cloudflareaccess.com", CF_ACCESS_AUD: "a".repeat(64) };
    expect(await envProblems(access)).toBe("");
    expect(await envProblems({ ...access, CF_ACCESS_AUD: undefined })).toMatch(
      /Set both CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD/,
    );
    expect(await envProblems({ ...access, CF_ACCESS_TEAM_DOMAIN: "https://login.example.in" })).toMatch(
      /CF_ACCESS_TEAM_DOMAIN must look like https:\/\/<your team>\.cloudflareaccess\.com/,
    );
    expect(await envProblems({ ...access, CF_ACCESS_AUD: "not-a-tag" })).toMatch(/audience tag/);
  });

  it("lets the shop app show S3 images with the public address alone", async () => {
    const s3 = { STORAGE_DRIVER: "s3", S3_PUBLIC_BASE_URL: "https://cdn.example.in/shop/" };
    expect(await envProblems({ ...store, ...s3 })).toBe("");
    expect(await envProblems({ ...store, STORAGE_DRIVER: "s3", S3_PUBLIC_BASE_URL: undefined })).toMatch(
      /S3_PUBLIC_BASE_URL: S3_PUBLIC_BASE_URL is required/,
    );
    // The admin app uploads, so it needs the bucket and its keys.
    expect(await envProblems({ ...s3, APP_SURFACE: "admin", STORE_URL: undefined })).toMatch(
      /S3_BUCKET: S3_BUCKET is required/,
    );

    setEnv({ ...production, ...store, ...s3 });
    const { publicImageUrl } = await import("@/lib/storage/public-url");
    expect(publicImageUrl("products/2026/11/a.webp")).toBe("https://cdn.example.in/shop/products/2026/11/a.webp");
    setEnv({ STORAGE_DRIVER: "local", S3_PUBLIC_BASE_URL: undefined });
    expect(publicImageUrl("products/2026/11/a.webp")).toBe("/media/products/2026/11/a.webp");
    expect(() => publicImageUrl("../secret.webp")).toThrow();
  });

  it("keeps the admin app's own checks, and knows only the three surfaces", async () => {
    expect(await envProblems({ APP_SURFACE: "admin", STORE_URL: "https://www.example.in" })).toBe("");
    expect(await envProblems({ APP_SURFACE: "admin", AUTH_SECRET: undefined })).toMatch(
      /AUTH_SECRET: AUTH_SECRET is required wherever the admin runs/,
    );
    expect(await envProblems({ APP_SURFACE: "admin", STORE_URL: "https://shop.example.in" })).toMatch(
      /must be different addresses/,
    );
    expect(await envProblems({ APP_SURFACE: "shop" })).toMatch(/APP_SURFACE/);
  });
});

describe("allowed origins", () => {
  async function originAllowed(origin: string, values: Record<string, string | undefined>): Promise<boolean> {
    setEnv({ APP_URL: "https://admin.example.in", STORE_URL: "https://www.example.in", ...values });
    const { assertSameOrigin } = await import("@/lib/security/request");
    const request = new Request("https://internal.example/api/x", { method: "POST", headers: { origin } });
    try {
      assertSameOrigin(request);
      return true;
    } catch (error) {
      if (error instanceof ForbiddenError) return false;
      throw error;
    }
  }

  it("are each app's own address only, or both for one app", async () => {
    expect(await originAllowed("https://www.example.in", { APP_SURFACE: "store" })).toBe(true);
    expect(await originAllowed("https://admin.example.in", { APP_SURFACE: "store" })).toBe(false);
    expect(await originAllowed("https://admin.example.in", { APP_SURFACE: "admin" })).toBe(true);
    expect(await originAllowed("https://www.example.in", { APP_SURFACE: "admin" })).toBe(false);
    expect(await originAllowed("https://www.example.in", { APP_SURFACE: "all" })).toBe(true);
    expect(await originAllowed("https://admin.example.in", { APP_SURFACE: "all" })).toBe(true);
    expect(await originAllowed("https://evil.example", { APP_SURFACE: "all" })).toBe(false);
  });
});
