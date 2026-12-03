import "server-only";

import { z } from "zod";

import { APP_SURFACES, type AppSurface } from "@/lib/surface";

/**
 * Server-side environment validation. Values are parsed lazily on first use (so `next build` can run
 * without secrets) and eagerly at server start via `instrumentation.ts`.
 * Never import this module from client components.
 */

const booleanString = z.enum(["true", "false", "1", "0"]).transform((value) => value === "true" || value === "1");

const optionalString = z
  .string()
  .trim()
  .transform((value) => (value === "" ? undefined : value))
  .optional();

/** A Razorpay API key id: test keys start with rzp_test_, live keys with rzp_live_. */
const RAZORPAY_KEY_ID_PATTERN = /^rzp_(test|live)_[A-Za-z0-9]{8,40}$/;
const RAZORPAY_API_URL_DEFAULT = "https://api.razorpay.com";

/** The 32 bytes of a base64/base64url key, or null when it is anything else. */
export function decodeKey32(value: string): Buffer | null {
  if (!/^[A-Za-z0-9+/_-]{43}={0,1}$/.test(value)) return null;
  const bytes = Buffer.from(value, "base64");
  return bytes.length === 32 ? bytes : null;
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

    /**
     * Which app this server is (docs/storefront-plan.md §2): "store" (the shop website, www.), "admin"
     * (admin., behind Cloudflare Access) or "all" (both: development, tests, and one app before the shop
     * launches). Each app refuses the other's paths and holds only its own secrets.
     */
    APP_SURFACE: z.preprocess((value) => (value === "" ? undefined : value), z.enum(APP_SURFACES).default("all")),
    /** The admin's sessions (Auth.js) and sign-in devices. Required wherever the admin runs ("admin", "all"). */
    AUTH_SECRET: optionalString
      .refine((value) => value === undefined || value.length >= 32, "AUTH_SECRET must be at least 32 characters")
      .refine(
        (value) => value === undefined || !/CHANGE_ME/i.test(value),
        "AUTH_SECRET is still the placeholder from .env.example",
      ),
    /** The admin app's public address (CSRF origin checks, Auth.js, links in emails). */
    APP_URL: z.url().optional(),
    /** The shop app's public address (its CSRF origin checks; the Razorpay and courier webhooks call it). */
    STORE_URL: z.preprocess((value) => (value === "" ? undefined : value), z.url().optional()),
    /** Only to refuse it on the shop app (the table owner's URL belongs to deploys). */
    MIGRATION_DATABASE_URL: optionalString,
    /**
     * Settings of the setup, deploy and backup jobs, read here only to refuse them in a running app in
     * production (each job has its own environment): see JOB_ONLY_SETTINGS.
     */
    ADMIN_PASSWORD: optionalString,
    DB_ADMIN_URL: optionalString,
    BACKUP_DATABASE_URL: optionalString,
    BACKUP_PRIVATE_KEY_FILE: optionalString,
    BACKUP_S3_ACCESS_KEY_ID: optionalString,
    BACKUP_S3_SECRET_ACCESS_KEY: optionalString,
    /** Read by Auth.js itself; validated here so production cannot start with a wrong value. */
    AUTH_URL: z.url().optional(),
    /** Reverse proxies in front of the app that append to X-Forwarded-For (nginx alone = 1). */
    TRUSTED_PROXY_HOPS: z.coerce.number().int().min(1).max(5).default(1),
    /** Behind Cloudflare only: take the client IP from CF-Connecting-IP. */
    TRUST_CF_CONNECTING_IP: booleanString.default(false),
    SESSION_MAX_AGE_HOURS: z.coerce
      .number()
      .int()
      .min(1)
      .max(24 * 30)
      .default(12),
    /**
     * Encrypts the admin's two-step sign-in secret at rest: 32 random bytes, base64 or base64url.
     * Required in production; development and tests derive a key from AUTH_SECRET when it is empty.
     * Kept separate from AUTH_SECRET so rotating that secret never locks the owner out.
     */
    ADMIN_TOTP_KEY: optionalString.refine((value) => value === undefined || decodeKey32(value) !== null, {
      error: "ADMIN_TOTP_KEY must be 32 random bytes in base64 (e.g. crypto.randomBytes(32).toString('base64url'))",
    }),

    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
    API_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(10).max(10_000).default(300),

    STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
    STORAGE_LOCAL_DIR: z.string().default("./storage"),
    S3_BUCKET: optionalString,
    S3_REGION: optionalString,
    S3_ENDPOINT: optionalString,
    S3_ACCESS_KEY_ID: optionalString,
    S3_SECRET_ACCESS_KEY: optionalString,
    S3_PUBLIC_BASE_URL: optionalString,
    S3_FORCE_PATH_STYLE: booleanString.default(false),

    DELHIVERY_API_TOKEN: optionalString,
    DELHIVERY_BASE_URL: z.url().default("https://staging-express.delhivery.com"),
    DELHIVERY_PICKUP_LOCATION: optionalString,
    DELHIVERY_WEBHOOK_SECRET: optionalString,
    COURIER_HTTP_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(15_000),

    /** Customer emails (SMTP: Gmail, Zoho ZeptoMail, any provider). Off when SMTP_HOST or EMAIL_FROM is empty. */
    SMTP_HOST: optionalString,
    SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(465),
    /** TLS from the first byte (port 465). Leave empty to decide from the port; 587 uses STARTTLS. */
    SMTP_SECURE: booleanString.optional(),
    SMTP_USER: optionalString,
    SMTP_PASSWORD: optionalString,
    /** Sender, e.g. "My Saree Shop <myshop@gmail.com>" (Gmail only sends from its own address). */
    EMAIL_FROM: optionalString,
    /** Where customer replies go (defaults to the business email from Settings, else EMAIL_FROM). */
    EMAIL_REPLY_TO: optionalString,
    /** How often the background sender retries failed emails and picks up any it missed. */
    EMAIL_RETRY_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(3600).default(30),
    /**
     * How the admin app sends: "smtp" (default, the SMTP_* settings) or "brevo" (Brevo's HTTPS API, for
     * hosts that block outgoing SMTP, such as Railway's Hobby plan). With "brevo" the admin app needs
     * BREVO_API_KEY and EMAIL_FROM; the shop app, which only queues emails, needs EMAIL_FROM alone.
     */
    EMAIL_PROVIDER: z.enum(["smtp", "brevo"]).default("smtp"),
    /** Brevo's API key (Brevo → SMTP & API → API keys). The admin app only: the shop app refuses it. */
    BREVO_API_KEY: optionalString,

    /**
     * Razorpay (online payments): the API key id and secret from the Razorpay Dashboard (Account &
     * Settings → API keys). Payment links and Razorpay refunds are off while they are empty. Test keys
     * (rzp_test_…) everywhere except production.
     */
    RAZORPAY_KEY_ID: optionalString.refine((value) => value === undefined || RAZORPAY_KEY_ID_PATTERN.test(value), {
      error: "RAZORPAY_KEY_ID must be a Razorpay key id: rzp_test_… or rzp_live_…",
    }),
    RAZORPAY_KEY_SECRET: optionalString,
    /** The secret typed into the Razorpay webhook (Dashboard → Webhooks); it signs every webhook. */
    RAZORPAY_WEBHOOK_SECRET: optionalString,
    /** Razorpay's API address. Only the tests change it (to a fake Razorpay on this machine). */
    RAZORPAY_API_URL: z.url().default(RAZORPAY_API_URL_DEFAULT),
    RAZORPAY_HTTP_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(15_000),

    /**
     * Website customer sign-in (Better Auth, storefront plan section 5): its own secret, never the admin's
     * AUTH_SECRET. Customer sign-in is off while it is empty. The shop app's secret only.
     */
    BETTER_AUTH_SECRET: optionalString
      .refine((value) => value === undefined || value.length >= 32, "BETTER_AUTH_SECRET must be at least 32 characters")
      .refine(
        (value) => value === undefined || !/CHANGE_ME/i.test(value),
        "BETTER_AUTH_SECRET is still the placeholder from .env.example",
      ),
    /** "Sign in with Google" (Google Cloud → OAuth client); off while either is empty. */
    GOOGLE_CLIENT_ID: optionalString,
    GOOGLE_CLIENT_SECRET: optionalString,
    /** Cloudflare Turnstile's secret: the bot check before a sign-in code is sent. Required in production. */
    TURNSTILE_SECRET_KEY: optionalString,
    /**
     * Turnstile's site key (public: the website's pages show the check with it). Set together with the
     * secret; the shop app needs both.
     */
    TURNSTILE_SITE_KEY: optionalString,
    /**
     * Cloudflare Access in front of the admin app (src/lib/security/cloudflare-access.ts): the team's
     * address (https://<team>.cloudflareaccess.com) and the Access application's audience tag. With both
     * set, the admin's pages and APIs also check Access's signed token on every request.
     */
    CF_ACCESS_TEAM_DOMAIN: optionalString.refine(
      (value) => value === undefined || /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com\/?$/.test(value),
      { message: "CF_ACCESS_TEAM_DOMAIN must look like https://<your team>.cloudflareaccess.com" },
    ),
    CF_ACCESS_AUD: optionalString.refine((value) => value === undefined || /^[0-9a-f]{64}$/.test(value), {
      message: "CF_ACCESS_AUD must be the Access application's audience tag (64 characters, 0-9 and a-f)",
    }),
  })
  .superRefine((env, ctx) => {
    if (env.STORAGE_DRIVER === "s3") {
      // The shop app only shows images: it needs the public address, never the bucket's write keys.
      const required =
        env.APP_SURFACE === "store"
          ? (["S3_PUBLIC_BASE_URL"] as const)
          : (["S3_BUCKET", "S3_REGION", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_PUBLIC_BASE_URL"] as const);
      for (const key of required) {
        if (!env[key]) {
          ctx.addIssue({ code: "custom", path: [key], message: `${key} is required when STORAGE_DRIVER=s3` });
        }
      }
    }
    checkRazorpayEnv(env, (path, message) => ctx.addIssue({ code: "custom", path: [path], message }));
    if (env.APP_SURFACE !== "store" && !env.AUTH_SECRET) {
      ctx.addIssue({
        code: "custom",
        path: ["AUTH_SECRET"],
        message: "AUTH_SECRET is required wherever the admin runs (at least 32 characters)",
      });
    }
    if (env.EMAIL_PROVIDER === "brevo" && env.APP_SURFACE !== "store" && !env.BREVO_API_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["BREVO_API_KEY"],
        message: 'BREVO_API_KEY is needed with EMAIL_PROVIDER="brevo" (the admin app sends the emails through it)',
      });
    }
    if (env.TURNSTILE_SECRET_KEY && !env.TURNSTILE_SITE_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["TURNSTILE_SITE_KEY"],
        message: "TURNSTILE_SITE_KEY is needed with TURNSTILE_SECRET_KEY (the website shows the check with it)",
      });
    }
    if (Boolean(env.CF_ACCESS_TEAM_DOMAIN) !== Boolean(env.CF_ACCESS_AUD)) {
      ctx.addIssue({
        code: "custom",
        path: [env.CF_ACCESS_TEAM_DOMAIN ? "CF_ACCESS_AUD" : "CF_ACCESS_TEAM_DOMAIN"],
        message: "Set both CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD (Cloudflare Access), or neither",
      });
    }
    if (Boolean(env.GOOGLE_CLIENT_ID) !== Boolean(env.GOOGLE_CLIENT_SECRET)) {
      ctx.addIssue({
        code: "custom",
        path: [env.GOOGLE_CLIENT_ID ? "GOOGLE_CLIENT_SECRET" : "GOOGLE_CLIENT_ID"],
        message: "Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither",
      });
    }
    if (env.NODE_ENV === "production") {
      const problem = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
      if (env.APP_SURFACE === "store") checkStoreProductionEnv(env, problem);
      else checkProductionEnv(env, problem);
      if (env.APP_SURFACE === "admin") {
        for (const key of STORE_ONLY_SECRETS) {
          if (env[key]) problem(key, `${key} belongs to the shop app only: remove it from the admin app's environment`);
        }
      }
      if (env.BETTER_AUTH_SECRET && env.BETTER_AUTH_SECRET.length < 43) {
        problem(
          "BETTER_AUTH_SECRET",
          "BETTER_AUTH_SECRET must be at least 43 characters (32 random bytes) in production",
        );
      }
      if (env.BETTER_AUTH_SECRET && !env.TURNSTILE_SECRET_KEY) {
        problem("TURNSTILE_SECRET_KEY", "TURNSTILE_SECRET_KEY is required in production while customers can sign in");
      }
      checkSharedProductionEnv(env, problem);
      // The setup and backup jobs' settings never belong to a running app (security review, 30 Nov 2026).
      for (const key of env.APP_SURFACE === "store"
        ? [...JOB_ONLY_SETTINGS, ...BACKUP_JOB_SETTINGS]
        : JOB_ONLY_SETTINGS) {
        if (env[key]) problem(key, `${key} belongs to a setup or backup job, never to a running app: remove it`);
      }
      // One app for both serves the admin: it must not also answer as a separate shop address.
      if (env.APP_SURFACE === "all" && env.STORE_URL && env.APP_URL) {
        if (new URL(env.STORE_URL).origin !== new URL(env.APP_URL).origin) {
          problem(
            "APP_SURFACE",
            "With a separate shop address (STORE_URL), run two apps: APP_SURFACE=store and APP_SURFACE=admin",
          );
        }
      }
      // Product photos and the bucket are reached over https only (a photo could otherwise be swapped).
      for (const key of ["S3_PUBLIC_BASE_URL", "S3_ENDPOINT"] as const) {
        if (env[key] && !env[key].startsWith("https://"))
          problem(key, `${key} must be an https:// address in production`);
      }
    }
  });

/** Never in a running app's environment in production. */
const JOB_ONLY_SETTINGS = ["ADMIN_PASSWORD", "DB_ADMIN_URL", "BACKUP_PRIVATE_KEY_FILE"] as const;
/** The backup job's own logins: never in the shop app's environment (the admin app is discouraged too). */
const BACKUP_JOB_SETTINGS = ["BACKUP_DATABASE_URL", "BACKUP_S3_ACCESS_KEY_ID", "BACKUP_S3_SECRET_ACCESS_KEY"] as const;

/** The shop app's secrets: the admin app never holds them (each app holds only its own). */
const STORE_ONLY_SECRETS = ["BETTER_AUTH_SECRET", "GOOGLE_CLIENT_SECRET", "TURNSTILE_SECRET_KEY"] as const;

/** Admin-only secrets: the shop app (internet-facing) must never hold them (storefront-plan §2). */
const ADMIN_ONLY_SECRETS = [
  "AUTH_SECRET",
  "ADMIN_TOTP_KEY",
  "SMTP_PASSWORD",
  "BREVO_API_KEY",
  // Razorpay's API key secret can refund money and read every payment: the shop app needs only the key
  // id (public) and the webhook secret.
  "RAZORPAY_KEY_SECRET",
  "DELHIVERY_API_TOKEN",
  "MIGRATION_DATABASE_URL",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
] as const;

/** The shop app in production: its own https address, customer sign-in, and none of the admin's secrets. */
function checkStoreProductionEnv(
  env: { STORE_URL?: string; BETTER_AUTH_SECRET?: string } & Partial<
    Record<(typeof ADMIN_ONLY_SECRETS)[number], string>
  >,
  problem: (path: string, message: string) => void,
): void {
  if (!env.STORE_URL) problem("STORE_URL", "STORE_URL is required for the shop app in production");
  else if (!isSecureOrLocal(env.STORE_URL)) problem("STORE_URL", "STORE_URL must be an https:// address in production");
  if (!env.BETTER_AUTH_SECRET)
    problem("BETTER_AUTH_SECRET", "BETTER_AUTH_SECRET is required for the shop app in production");
  for (const key of ADMIN_ONLY_SECRETS) {
    if (env[key]) problem(key, `${key} belongs to the admin app only: remove it from the shop app's environment`);
  }
}

/** Both apps in production. */
function checkSharedProductionEnv(
  env: {
    APP_SURFACE: AppSurface;
    APP_URL?: string;
    STORE_URL?: string;
    DELHIVERY_BASE_URL: string;
    DELHIVERY_WEBHOOK_SECRET?: string;
  },
  problem: (path: string, message: string) => void,
): void {
  if (env.DELHIVERY_WEBHOOK_SECRET && env.DELHIVERY_WEBHOOK_SECRET.length < 32) {
    problem("DELHIVERY_WEBHOOK_SECRET", "DELHIVERY_WEBHOOK_SECRET must be at least 32 characters");
  }
  if (!env.DELHIVERY_BASE_URL.startsWith("https://")) {
    problem("DELHIVERY_BASE_URL", "DELHIVERY_BASE_URL must be an https:// address");
  }
  if (env.STORE_URL && env.APP_URL && env.APP_SURFACE !== "all") {
    if (new URL(env.STORE_URL).origin === new URL(env.APP_URL).origin) {
      problem("STORE_URL", "STORE_URL and APP_URL must be different addresses (www. and admin.)");
    }
  }
}

/**
 * Razorpay keys come as a pair, a webhook secret needs them (each webhook is checked against Razorpay's
 * API), and live keys are refused outside production, so a development or test server can never take
 * real money. The shop app (APP_SURFACE=store) is the exception: it has the key id and the webhook
 * secret only (in production its key secret is refused), as only the admin app calls Razorpay's API.
 */
function checkRazorpayEnv(
  env: {
    NODE_ENV: string;
    APP_SURFACE: AppSurface;
    RAZORPAY_KEY_ID?: string;
    RAZORPAY_KEY_SECRET?: string;
    RAZORPAY_WEBHOOK_SECRET?: string;
    RAZORPAY_API_URL: string;
  },
  problem: (path: string, message: string) => void,
): void {
  const shop = env.APP_SURFACE === "store";
  if (shop) {
    if (env.RAZORPAY_KEY_SECRET && !env.RAZORPAY_KEY_ID) {
      problem("RAZORPAY_KEY_ID", "RAZORPAY_KEY_ID is missing (the shop app needs the key id, not its secret)");
    }
    if (env.RAZORPAY_WEBHOOK_SECRET && !env.RAZORPAY_KEY_ID) {
      problem("RAZORPAY_WEBHOOK_SECRET", "RAZORPAY_WEBHOOK_SECRET needs RAZORPAY_KEY_ID too");
    }
  } else {
    if (Boolean(env.RAZORPAY_KEY_ID) !== Boolean(env.RAZORPAY_KEY_SECRET)) {
      problem(
        env.RAZORPAY_KEY_ID ? "RAZORPAY_KEY_SECRET" : "RAZORPAY_KEY_ID",
        "Set both RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET (the key id and its secret), or neither",
      );
    }
    if (env.RAZORPAY_WEBHOOK_SECRET && !(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET)) {
      problem("RAZORPAY_WEBHOOK_SECRET", "RAZORPAY_WEBHOOK_SECRET needs RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET too");
    }
  }
  if (env.NODE_ENV !== "production" && env.RAZORPAY_KEY_ID?.startsWith("rzp_live_")) {
    problem(
      "RAZORPAY_KEY_ID",
      "Live Razorpay keys (rzp_live_…) are only accepted in production. Use test keys (rzp_test_…) here.",
    );
  }
  if (env.NODE_ENV === "production") {
    if (env.RAZORPAY_WEBHOOK_SECRET && env.RAZORPAY_WEBHOOK_SECRET.length < 32) {
      problem("RAZORPAY_WEBHOOK_SECRET", "RAZORPAY_WEBHOOK_SECRET must be at least 32 characters");
    }
    if (!isSecureOrLocal(env.RAZORPAY_API_URL)) {
      problem(
        "RAZORPAY_API_URL",
        `RAZORPAY_API_URL must be an https:// address (normally ${RAZORPAY_API_URL_DEFAULT})`,
      );
    }
  }
}

/** Plain http is accepted only for a production build running on this machine (e.g. the e2e tests). */
function isSecureOrLocal(url: string): boolean {
  const { protocol, hostname } = new URL(url);
  return protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

/** The admin app (or both) in production. */
function checkProductionEnv(
  env: {
    AUTH_SECRET?: string;
    APP_URL?: string;
    AUTH_URL?: string;
    ADMIN_TOTP_KEY?: string;
  },
  problem: (path: string, message: string) => void,
): void {
  if (!env.ADMIN_TOTP_KEY) {
    problem(
      "ADMIN_TOTP_KEY",
      "ADMIN_TOTP_KEY is required in production (32 random bytes: node -e \"console.log(require('crypto').randomBytes(32).toString('base64url'))\")",
    );
  }
  if (!env.APP_URL) problem("APP_URL", "APP_URL is required in production");
  else if (!isSecureOrLocal(env.APP_URL)) problem("APP_URL", "APP_URL must be an https:// address in production");
  // Auth.js decides the session cookie's Secure flag from AUTH_URL; without it, from proxy headers.
  if (!env.AUTH_URL) problem("AUTH_URL", "AUTH_URL is required in production (the same address as APP_URL)");
  else if (env.APP_URL && new URL(env.AUTH_URL).origin !== new URL(env.APP_URL).origin) {
    problem("AUTH_URL", "AUTH_URL must have the same origin as APP_URL");
  }
  if (env.AUTH_SECRET && env.AUTH_SECRET.length < 43) {
    problem("AUTH_SECRET", "AUTH_SECRET must be at least 43 characters (32 random bytes) in production");
  }
}

export type Env = z.output<typeof envSchema>;

let cached: Env | undefined;

export function getEnv(): Env {
  if (cached) return cached;
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  cached = result.data;
  return cached;
}

/**
 * True when customer emails can be sent: a sender address, and an SMTP server or (EMAIL_PROVIDER
 * "brevo") Brevo's API key. The shop app only queues emails for the admin app to send, so with Brevo
 * it needs just the sender address, and never holds the key.
 */
export function isEmailSetUp(env: Env = getEnv()): boolean {
  if (!env.EMAIL_FROM) return false;
  if (env.EMAIL_PROVIDER === "brevo") return env.APP_SURFACE === "store" || Boolean(env.BREVO_API_KEY);
  return Boolean(env.SMTP_HOST);
}

/** The admin's AUTH_SECRET (sessions, sign-in devices, the development two-step key). */
export function requireAuthSecret(env: Env = getEnv()): string {
  if (!env.AUTH_SECRET) throw new Error("AUTH_SECRET is not set: the admin's sign-in needs it.");
  return env.AUTH_SECRET;
}

/** True when the Razorpay keys are set (payment links and Razorpay refunds are on). */
export function isRazorpayConfigured(env: Env = getEnv()): boolean {
  return Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);
}

/** True when the Delhivery adapter has the credentials it needs. */
export function isDelhiveryConfigured(env: Env = getEnv()): boolean {
  return Boolean(env.DELHIVERY_API_TOKEN && env.DELHIVERY_PICKUP_LOCATION);
}

/** True when website customers can sign in here: the shop app (or one app for both) with its own secret. */
export function isCustomerAuthConfigured(env: Env = getEnv()): boolean {
  return env.APP_SURFACE !== "admin" && Boolean(env.BETTER_AUTH_SECRET);
}

/** For tests only. */
export function resetEnvCache(): void {
  cached = undefined;
}
