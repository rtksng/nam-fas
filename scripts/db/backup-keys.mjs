/**
 * Backup encryption with age (https://age-encryption.org), using the reference JavaScript
 * implementation by age's author (`age-encryption`, BSD licence).
 *
 * Backups are locked with a PUBLIC key, which is all the server ever holds. Only the matching PRIVATE
 * key, which the owner keeps offline (a password manager, or printed on paper), opens them. So the
 * copies in the bucket stay unreadable to anyone who steals the bucket's access key, or the server.
 *
 * New keys are post-quantum hybrid keys (ML-KEM-768 + X25519: `age1pq1…` / `AGE-SECRET-KEY-PQ-1…`),
 * so a copy of today's backups cannot be opened later by a quantum computer. Plain X25519 keys
 * (`age1…` / `AGE-SECRET-KEY-1…`) work too. The standard `age` command-line tool (1.3 or newer) opens
 * the files without this project: `age -d -i backup-private-key.txt file.dump.age > file.dump`.
 */
import { open } from "node:fs/promises";

import * as age from "age-encryption";

/** The first bytes of every (binary) age file. */
export const AGE_FILE_MAGIC = "age-encryption.org/v1\n";

/** A problem with a backup key or an encrypted file, explained for the shop owner. */
export class BackupKeyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BackupKeyError";
    this.code = code;
  }
}

/** The public key(s) in BACKUP_PUBLIC_KEY: one, or several separated by commas, spaces or new lines. */
export function parsePublicKeys(value) {
  const keys = (value ?? "").split(/[\s,]+/).filter(Boolean);
  for (const key of keys) {
    if (/^AGE-SECRET-KEY-/i.test(key)) {
      throw new BackupKeyError(
        "PRIVATE_KEY_ON_SERVER",
        "BACKUP_PUBLIC_KEY holds a backup PRIVATE key (AGE-SECRET-KEY-…), which must never be on the server. " +
          "Remove it, make a new key pair on your own computer (pnpm db:backup:key) and put only the new " +
          "public key here. The old pair is no longer secret.",
      );
    }
    try {
      new age.Encrypter().addRecipient(key);
    } catch {
      throw new BackupKeyError(
        "INVALID_PUBLIC_KEY",
        `BACKUP_PUBLIC_KEY is not a backup public key: it should start with "age1" (made by pnpm db:backup:key).`,
      );
    }
  }
  return keys;
}

/**
 * The private key(s) in a key file (age's format: one key per line, `#` comments) or a pasted key.
 * Throws when there is none, or when a public key was given instead.
 */
export function parsePrivateKeys(text) {
  const keys = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  if (keys.length === 0) {
    throw new BackupKeyError("NO_PRIVATE_KEY", "No backup private key found (it starts with AGE-SECRET-KEY-).");
  }
  for (const key of keys) {
    if (/^age1/i.test(key)) {
      throw new BackupKeyError(
        "PUBLIC_KEY_GIVEN",
        "That is the backup PUBLIC key. Opening a backup needs the PRIVATE key, which starts with AGE-SECRET-KEY-.",
      );
    }
    try {
      new age.Decrypter().addIdentity(key);
    } catch {
      throw new BackupKeyError(
        "INVALID_PRIVATE_KEY",
        "That is not a backup private key: it should be one line starting with AGE-SECRET-KEY-.",
      );
    }
  }
  return keys;
}

/** A new post-quantum hybrid key pair. */
export async function generateKeyPair() {
  const privateKey = await age.generateHybridIdentity();
  return { privateKey, publicKey: await age.identityToRecipient(privateKey) };
}

/** The private key file: age's identity-file format, so the standard `age` tool can use it too. */
export function privateKeyFileText({ privateKey, publicKey, createdAt }) {
  return [
    "# Saree shop backup PRIVATE key: it opens the encrypted backups. Keep it secret, and never put it on",
    "# the server. Without it the backups can never be opened.",
    `# created: ${createdAt.toISOString()}`,
    `# public key: ${publicKey}`,
    privateKey,
    "",
  ].join("\n");
}

/**
 * Encrypts a stream of bytes for the given public keys; returns the encrypted stream (age format).
 *
 * @param {ReadableStream<Uint8Array>} plaintext
 * @param {string[]} publicKeys
 * @returns {Promise<ReadableStream<Uint8Array>>}
 */
export async function encryptStream(plaintext, publicKeys) {
  if (publicKeys.length === 0) throw new BackupKeyError("NO_PUBLIC_KEY", "No backup public key to encrypt with.");
  const encrypter = new age.Encrypter();
  for (const key of publicKeys) encrypter.addRecipient(key);
  return encrypter.encrypt(plaintext);
}

/**
 * Decrypts an encrypted stream. A wrong key fails here, before any byte is returned. A damaged or cut-off
 * file fails while the returned stream is read: each 64 KiB piece is checked before it is passed on.
 * Map those errors with {@link explainDecryptError}.
 *
 * @param {ReadableStream<Uint8Array>} ciphertext
 * @param {string[]} privateKeys
 * @returns {Promise<ReadableStream<Uint8Array>>}
 */
export async function decryptStream(ciphertext, privateKeys) {
  const decrypter = new age.Decrypter();
  for (const key of privateKeys) decrypter.addIdentity(key);
  try {
    return await decrypter.decrypt(ciphertext);
  } catch (error) {
    throw explainDecryptError(error);
  }
}

/** The owner-facing explanation of a decryption failure. */
export function explainDecryptError(error) {
  if (error instanceof BackupKeyError) return error;
  if (/no identity matched/i.test(error?.message ?? "")) {
    return new BackupKeyError(
      "WRONG_PRIVATE_KEY",
      "This private key does not open this backup: it was locked with a different backup key.",
    );
  }
  return new BackupKeyError(
    "DAMAGED_BACKUP",
    "The backup file is damaged or incomplete: it failed the integrity check. Download it again, or use an older backup.",
  );
}

/** Whether the file is an encrypted backup (starts like an age file). */
export async function isEncryptedBackup(file) {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(AGE_FILE_MAGIC.length);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return bytesRead === buffer.length && buffer.toString("latin1") === AGE_FILE_MAGIC;
  } finally {
    await handle.close();
  }
}
