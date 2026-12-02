import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * A variable from the environment, falling back to the project's .env file; null when set in neither.
 * A variable set to an empty value in the environment means "off": the .env file is not consulted.
 */
export function readEnvValue(name) {
  if (Object.hasOwn(process.env, name)) return process.env[name] || null;
  const envFile = path.join(projectRoot, ".env");
  if (existsSync(envFile)) {
    const match = readFileSync(envFile, "utf8").match(new RegExp(`^${name}\\s*=\\s*"?([^"\\r\\n]+)"?`, "m"));
    if (match) return match[1];
  }
  return null;
}

/** DATABASE_URL from the environment, falling back to the project's .env file. */
export function readDatabaseUrl() {
  const value = readEnvValue("DATABASE_URL");
  if (value) return value;
  console.error("DATABASE_URL is not set (environment or .env).");
  process.exit(1);
}

/**
 * The URL for work that needs the table owner (migrations, restores, grants): MIGRATION_DATABASE_URL,
 * or DATABASE_URL in a setup with a single database user.
 */
export function readOwnerDatabaseUrl() {
  return readEnvValue("MIGRATION_DATABASE_URL") ?? readDatabaseUrl();
}

/** The value of `KEY="value"` in env-file text, or null. */
export function envFileValue(content, key) {
  const match = content.match(new RegExp(`^${key}\\s*=\\s*"?([^"\\r\\n]*)"?`, "m"));
  return match ? match[1] : null;
}

/** Sets `KEY="value"` in env-file text (replacing the line if the key is there). */
export function upsertEnvLine(content, key, value) {
  const line = `${key}="${value}"`;
  const pattern = new RegExp(`^${key}=.*$`, "m");
  if (pattern.test(content)) return content.replace(pattern, () => line);
  return `${content}${content && !content.endsWith("\n") ? "\n" : ""}${line}\n`;
}

/** libpq TLS settings that may appear as DATABASE_URL query parameters, and their environment names. */
const SSL_PARAMS = {
  sslmode: "PGSSLMODE",
  sslrootcert: "PGSSLROOTCERT",
  sslcert: "PGSSLCERT",
  sslkey: "PGSSLKEY",
};

export function parseDatabaseUrl(value) {
  const url = new URL(value);
  const ssl = {};
  for (const [param, envName] of Object.entries(SSL_PARAMS)) {
    const setting = url.searchParams.get(param);
    if (setting) ssl[envName] = setting;
  }
  return {
    host: url.hostname || "localhost",
    port: url.port || "5432",
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.replace(/^\//, "")),
    ssl,
  };
}

/**
 * Environment for pg_dump / pg_restore: the password via PGPASSWORD (never on the command line) and the
 * URL's TLS settings (sslmode, sslrootcert, …), which the separate host/port/user arguments would lose.
 */
export function pgEnv(db) {
  return { ...process.env, ...db.ssl, PGPASSWORD: db.password };
}

export function pgBin(name) {
  return process.env.PG_BIN ? path.join(process.env.PG_BIN, name) : name;
}

/**
 * The command line's options and file arguments (node:util parseArgs). A bare `--` is dropped, since
 * `pnpm <script> -- <args>` passes it on.
 */
export function cliArgs(options, argv = process.argv.slice(2)) {
  return parseArgs({ args: argv.filter((arg) => arg !== "--"), options, allowPositionals: true, strict: true });
}

/**
 * Runs a program and waits for it without blocking, passing its output on to ours. Its output goes
 * through pipes rather than inheriting our own handles, which is the more robust choice on Windows.
 * Resolves with `{ status }`, or `{ error }` when the program could not be started.
 */
export function runTool(command, args, { env = process.env } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], env });
    child.stdout.on("data", (chunk) => process.stdout.write(chunk));
    child.stderr.on("data", (chunk) => process.stderr.write(chunk));
    child.once("error", (error) => resolve({ error, status: null }));
    child.once("close", (status) => resolve({ error: null, status }));
  });
}

/** Exits once everything written to stdout and stderr has gone out (writes to a pipe can be queued). */
export async function exitWhenFlushed(code) {
  await Promise.all(
    [process.stdout, process.stderr].map((stream) => new Promise((resolve) => stream.write("", () => resolve()))),
  );
  process.exit(code);
}

/** {@link cliArgs} for a command: an unknown option prints the problem and the usage, then exits. */
export function commandLine(options, usage) {
  try {
    return cliArgs(options);
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\nUsage: ${usage}`);
    process.exit(1);
  }
}

/** Reads a line without showing it (for secrets); a pasted value may end with its line break. */
export function promptHidden(question, { input = process.stdin, output = process.stdout } = {}) {
  if (!input.isTTY) {
    return Promise.reject(new Error("This needs an interactive terminal to type or paste into."));
  }
  output.write(question);
  input.setRawMode(true);
  input.resume();
  input.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = (error) => {
      input.setRawMode(false);
      input.pause();
      input.off("data", onData);
      output.write("\n");
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\u0003") return finish(new Error("Cancelled."));
        if (char === "\r" || char === "\n" || char === "\u0004") return finish();
        if (char === "\u0008" || char === "\u007f") value = value.slice(0, -1);
        else value += char;
      }
    };
    input.on("data", onData);
  });
}
