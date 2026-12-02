// Unit tests never touch the database; provide harmless env values for modules that read config.
Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://unit:unit@localhost:1/unit",
  AUTH_SECRET: process.env.AUTH_SECRET ?? "unit-test-secret-unit-test-secret-unit-test",
  LOG_LEVEL: "error",
});

// Customer sign-in starts off: in a full `pnpm test` run the integration project's global setup (same
// process) turns it on for its own tests, and the production checks here would then want Turnstile.
// Tests that need it set it themselves.
for (const key of [
  "BETTER_AUTH_SECRET",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "TURNSTILE_SECRET_KEY",
  "TURNSTILE_SITE_KEY",
]) {
  delete process.env[key];
}
