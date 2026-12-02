#!/usr/bin/env node
/**
 * Project-local PostgreSQL cluster for development and testing.
 *
 * Uses the PostgreSQL binaries already installed on this machine (pg_ctl, initdb, psql
 * must be on PATH, or set PG_BIN) to run an isolated cluster whose data lives in
 * ./.local/postgres (git-ignored). It never touches any other PostgreSQL server.
 *
 * Usage:
 *   node scripts/db/local-postgres.mjs init     # create the cluster, the database users and databases;
 *                                               # write the .env DB URLs. Re-run it to upgrade an older
 *                                               # cluster (one user for everything) to separate users.
 *   node scripts/db/local-postgres.mjs start    # start the cluster
 *   node scripts/db/local-postgres.mjs stop     # stop the cluster
 *   node scripts/db/local-postgres.mjs status   # show whether it is running
 *
 * Database users as in production (scripts/db/roles.mjs): saree_owner owns every database and table
 * (migrations, test resets), saree_app is what the app and the tests' code run as, saree_backup reads,
 * saree_store is the shop app's user (STORE_DATABASE_URL; the tests check its few rights).
 *
 * Environment overrides: PG_BIN, LOCAL_PG_PORT (default 5433).
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

import { envFileValue, upsertEnvLine } from "./common.mjs";
import {
  applyPrivileges,
  connect,
  ensureRoles,
  generatePassword,
  inTransaction,
  passwordFromUrl,
  ROLES,
  takeOwnership,
} from "./roles.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const BASE_DIR = path.join(ROOT, ".local", "postgres");
const DATA_DIR = path.join(BASE_DIR, "data");
const LOG_FILE = path.join(BASE_DIR, "postgres.log");
const SUPERUSER_PASS_FILE = path.join(BASE_DIR, "superuser.pass");
const ENV_FILE = path.join(ROOT, ".env");
const PORT = Number(process.env.LOCAL_PG_PORT ?? 5433);
const DATABASES = {
  DATABASE_URL: "saree_dev",
  TEST_DATABASE_URL: "saree_test",
  E2E_DATABASE_URL: "saree_e2e",
};

function bin(name) {
  return process.env.PG_BIN ? path.join(process.env.PG_BIN, name) : name;
}

function run(cmd, args, options = {}) {
  const result = spawnSync(bin(cmd), args, { encoding: "utf8", ...options });
  if (result.error) {
    throw new Error(
      `Could not run ${cmd}: ${result.error.message}. Is PostgreSQL installed and on PATH (or PG_BIN set)?`,
    );
  }
  return result;
}

function mustRun(cmd, args, options = {}) {
  const result = run(cmd, args, options);
  if (result.status !== 0) {
    throw new Error(`${cmd} failed (exit ${result.status}):\n${result.stderr || result.stdout}`);
  }
  return result;
}

function generateSecret(bytes = 24) {
  return randomBytes(bytes).toString("base64url");
}

function isInitialized() {
  return existsSync(path.join(DATA_DIR, "PG_VERSION"));
}

function isRunning() {
  if (!isInitialized()) return false;
  return run("pg_ctl", ["-D", DATA_DIR, "status"]).status === 0;
}

function readEnvFile() {
  return existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
}

function start() {
  if (!isInitialized()) throw new Error("Cluster is not initialized. Run: pnpm db:local:init");
  if (isRunning()) {
    console.log(`Local PostgreSQL already running on port ${PORT}.`);
    return;
  }
  // stdio must not be piped: the detached server process would inherit the pipe handles and
  // keep this script waiting forever (notably on Windows). Output goes to the log file instead.
  const result = run("pg_ctl", ["-D", DATA_DIR, "-l", LOG_FILE, "-o", `-p ${PORT}`, "-w", "-t", "60", "start"], {
    stdio: "ignore",
  });
  if (result.status !== 0 || !isRunning()) {
    throw new Error(`pg_ctl start failed (exit ${result.status}). See ${path.relative(ROOT, LOG_FILE)}.`);
  }
  console.log(`Local PostgreSQL started on localhost:${PORT} (log: ${path.relative(ROOT, LOG_FILE)}).`);
}

function stop() {
  if (!isRunning()) {
    console.log("Local PostgreSQL is not running.");
    return;
  }
  mustRun("pg_ctl", ["-D", DATA_DIR, "-m", "fast", "-w", "stop"]);
  console.log("Local PostgreSQL stopped.");
}

function status() {
  if (!isInitialized()) {
    console.log("Local PostgreSQL cluster is not initialized.");
    return;
  }
  console.log(isRunning() ? `Running on localhost:${PORT}.` : "Initialized but not running.");
}

function superuserUrl(database) {
  const password = readFileSync(SUPERUSER_PASS_FILE, "utf8").trim();
  return `postgresql://postgres:${encodeURIComponent(password)}@localhost:${PORT}/${encodeURIComponent(database)}`;
}

function localUrl(role, password, database) {
  return `postgresql://${role}:${password}@localhost:${PORT}/${database}?schema=public`;
}

async function init() {
  mkdirSync(BASE_DIR, { recursive: true });

  if (!isInitialized()) {
    writeFileSync(SUPERUSER_PASS_FILE, `${generateSecret()}\n`, { mode: 0o600 });
    const baseArgs = [
      "-D",
      DATA_DIR,
      "-U",
      "postgres",
      "--auth=scram-sha-256",
      `--pwfile=${SUPERUSER_PASS_FILE}`,
      "--encoding=UTF8",
      "-c",
      `port=${PORT}`,
      "-c",
      "listen_addresses=localhost",
      "-c",
      "timezone=UTC",
      "-c",
      "log_timezone=UTC",
    ];
    // Prefer the deterministic builtin collation provider (PostgreSQL 17+); fall back to the C locale.
    let result = run("initdb", [...baseArgs, "--locale-provider=builtin", "--builtin-locale=C.UTF-8", "--locale=C"]);
    if (result.status !== 0) {
      result = run("initdb", [...baseArgs, "--locale=C"]);
    }
    if (result.status !== 0) {
      throw new Error(`initdb failed:\n${result.stderr || result.stdout}`);
    }
    console.log(`Initialized PostgreSQL cluster in ${path.relative(ROOT, DATA_DIR)}.`);
  } else {
    console.log("Cluster already initialized; reusing it.");
  }

  start();

  // Passwords already in .env for these users are kept, so re-running init changes no working URL.
  let env = readEnvFile();
  const passwords = {
    app: passwordFromUrl(envFileValue(env, "DATABASE_URL"), ROLES.app) ?? generatePassword(),
    owner: passwordFromUrl(envFileValue(env, "MIGRATION_DATABASE_URL"), ROLES.owner) ?? generatePassword(),
    backup: passwordFromUrl(envFileValue(env, "BACKUP_DATABASE_URL"), ROLES.backup) ?? generatePassword(),
    store: passwordFromUrl(envFileValue(env, "STORE_DATABASE_URL"), ROLES.store) ?? generatePassword(),
  };

  const admin = await connect(superuserUrl("postgres"));
  let databases;
  try {
    // The owner may create databases here only (test databases, Prisma's shadow database).
    await ensureRoles(admin, { passwords, ownerCanCreateDatabases: true });
    for (const name of Object.values(DATABASES)) {
      const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
      if (exists.rowCount === 0) {
        await admin.query(
          `CREATE DATABASE ${pg.escapeIdentifier(name)} OWNER ${pg.escapeIdentifier(ROLES.owner)} ENCODING 'UTF8' TEMPLATE template0`,
        );
      }
    }
    // Every project database, including those made later by tests and checks (saree_test_*, saree_ui_shared).
    const { rows } = await admin.query(
      "SELECT datname FROM pg_database WHERE NOT datistemplate AND pg_get_userbyid(datdba) = ANY($1::text[]) ORDER BY datname",
      [[ROLES.app, ROLES.owner]],
    );
    databases = rows.map((row) => row.datname);
  } finally {
    await admin.end();
  }

  for (const name of databases) {
    const client = await connect(superuserUrl(name));
    try {
      // One transaction per database: a running app sees the old rights or the new ones, never a mix.
      await inTransaction(client, async () => {
        await takeOwnership(client, name);
        await applyPrivileges(client, name);
      });
    } finally {
      await client.end();
    }
  }

  env = upsertEnvLine(env, "DATABASE_URL", localUrl(ROLES.app, passwords.app, DATABASES.DATABASE_URL));
  env = upsertEnvLine(env, "MIGRATION_DATABASE_URL", localUrl(ROLES.owner, passwords.owner, DATABASES.DATABASE_URL));
  env = upsertEnvLine(env, "BACKUP_DATABASE_URL", localUrl(ROLES.backup, passwords.backup, DATABASES.DATABASE_URL));
  env = upsertEnvLine(env, "STORE_DATABASE_URL", localUrl(ROLES.store, passwords.store, DATABASES.DATABASE_URL));
  env = upsertEnvLine(env, "TEST_DATABASE_URL", localUrl(ROLES.app, passwords.app, DATABASES.TEST_DATABASE_URL));
  env = upsertEnvLine(env, "E2E_DATABASE_URL", localUrl(ROLES.app, passwords.app, DATABASES.E2E_DATABASE_URL));
  writeFileSync(ENV_FILE, env);

  console.log(`Users ${Object.values(ROLES).join(", ")} are ready; ${ROLES.owner} owns ${databases.join(", ")}.`);
  console.log(
    "DATABASE_URL, MIGRATION_DATABASE_URL, BACKUP_DATABASE_URL, STORE_DATABASE_URL, TEST_DATABASE_URL and E2E_DATABASE_URL were written to .env.",
  );
  console.log(`Superuser password is stored in ${path.relative(ROOT, SUPERUSER_PASS_FILE)} (git-ignored).`);
}

const commands = { init, start, stop, status };
const command = process.argv[2];
if (!commands[command]) {
  console.error("Usage: node scripts/db/local-postgres.mjs <init|start|stop|status>");
  process.exit(1);
}
try {
  await commands[command]();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
