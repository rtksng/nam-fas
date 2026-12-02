#!/usr/bin/env node
/**
 * Makes the backup key pair (see backup-keys.mjs). Run it on YOUR computer, never on the server:
 *
 *   pnpm db:backup:key                       # .local/backup-private-key.txt + .local/backup-public-key.txt
 *   pnpm db:backup:key -- --out E:/keys      # into another folder (a USB stick, say)
 *   pnpm db:backup:key -- --env-file .env    # also sets BACKUP_PUBLIC_KEY in that env file
 *
 * The private key goes into a file readable by you only and is never printed. Existing key files are
 * never replaced: backups locked with the old public key still need the old private key.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { generateKeyPair, parsePublicKeys, privateKeyFileText } from "./backup-keys.mjs";
import { commandLine, envFileValue, projectRoot, upsertEnvLine } from "./common.mjs";

process.umask(0o077);

const { values } = commandLine(
  { out: { type: "string" }, "env-file": { type: "string" } },
  "pnpm db:backup:key [-- --out <folder>] [--env-file <env file>]",
);
const dir = path.resolve(values.out ?? path.join(projectRoot, ".local"));
const privateFile = path.join(dir, "backup-private-key.txt");
const publicFile = path.join(dir, "backup-public-key.txt");
for (const file of [privateFile, publicFile]) {
  if (existsSync(file)) {
    console.error(
      `${file} already exists. Keep it: backups locked with that key need it. To make a new pair, ` +
        "move the old files somewhere safe first, or use --out <another folder>.",
    );
    process.exit(1);
  }
}

mkdirSync(dir, { recursive: true, mode: 0o700 });
const { privateKey, publicKey } = await generateKeyPair();
writeFileSync(privateFile, privateKeyFileText({ privateKey, publicKey, createdAt: new Date() }), {
  mode: 0o600,
  flag: "wx",
});
writeFileSync(publicFile, `${publicKey}\n`, { mode: 0o600, flag: "wx" });

let envNote = "";
if (values["env-file"]) {
  const envFile = path.resolve(values["env-file"]);
  const content = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
  const previous = envFileValue(content, "BACKUP_PUBLIC_KEY");
  writeFileSync(envFile, upsertEnvLine(content, "BACKUP_PUBLIC_KEY", parsePublicKeys(publicKey)[0]), { mode: 0o600 });
  envNote = previous
    ? `\nBACKUP_PUBLIC_KEY in ${envFile} was replaced. Keep the OLD private key until the backups made with it\n` +
      "have expired (a year): only it opens them.\n"
    : `\nBACKUP_PUBLIC_KEY is set in ${envFile}.\n`;
}

console.log(`Backup key pair made.

  Private key: ${privateFile}
               Opens the backups. Keep it secret, and never put it on the server.
  Public key:  ${publicFile}
               Locks the backups. It goes on the server as BACKUP_PUBLIC_KEY.
${envNote}
Next:
  1. Save the private key where you will find it in a disaster, away from the server: your password
     manager (paste the line starting with AGE-SECRET-KEY-), and ideally a printed copy too.
     Without it nobody, not even the developer, can open the backups.
  2. Then delete the private key file from this computer.
  3. Set BACKUP_PUBLIC_KEY to the public key file's contents in the backup job's settings.`);
