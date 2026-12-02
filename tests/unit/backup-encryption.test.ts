import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import * as age from "age-encryption";
import { afterAll, describe, expect, it } from "vitest";

import {
  AGE_FILE_MAGIC,
  decryptStream,
  encryptStream,
  explainDecryptError,
  generateKeyPair,
  isEncryptedBackup,
  parsePrivateKeys,
  parsePublicKeys,
  privateKeyFileText,
} from "../../scripts/db/backup-keys.mjs";
import { cliArgs, readEnvValue } from "../../scripts/db/common.mjs";
import { backupTimeFromName, describeSummary } from "../../scripts/db/restore-backup.mjs";

const tmp = mkdtempSync(path.join(os.tmpdir(), "saree-backup-keys-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A stream of `data` in odd-sized pieces, as pg_dump's pipe delivers it. */
function streamOf(data: Uint8Array, pieceSize = 10_007): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (let at = 0; at < data.length; at += pieceSize) {
        controller.enqueue(new Uint8Array(data.subarray(at, at + pieceSize)));
      }
      controller.close();
    },
  });
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  return Buffer.from(await new Response(stream).arrayBuffer());
}

async function encrypt(data: Uint8Array, publicKeys: string[]): Promise<Buffer> {
  return readAll(await encryptStream(streamOf(data), publicKeys));
}

async function decrypt(ciphertext: Uint8Array, privateKeys: string[]): Promise<Buffer> {
  return readAll(await decryptStream(streamOf(ciphertext, 65_536), privateKeys));
}

describe("backup key pairs", () => {
  it("are post-quantum hybrid age keys, and the private key file reads back", async () => {
    const pair = await generateKeyPair();
    expect(pair.privateKey).toMatch(/^AGE-SECRET-KEY-PQ-1[0-9A-Z]+$/);
    expect(pair.publicKey).toMatch(/^age1pq1[0-9a-z]+$/);
    expect(await age.identityToRecipient(pair.privateKey)).toBe(pair.publicKey);

    const text = privateKeyFileText({ ...pair, createdAt: new Date("2026-11-27T10:00:00Z") });
    expect(text).toContain("# created: 2026-11-27T10:00:00.000Z");
    expect(text).toContain(`# public key: ${pair.publicKey}`);
    expect(parsePrivateKeys(text)).toEqual([pair.privateKey]);
    expect(parsePrivateKeys(text.replace(/\n/g, "\r\n"))).toEqual([pair.privateKey]);
    expect(parsePrivateKeys(`  ${pair.privateKey}  `)).toEqual([pair.privateKey]);
  });
});

describe("BACKUP_PUBLIC_KEY", () => {
  it("takes one key or several, separated by commas, spaces or new lines", async () => {
    const one = (await generateKeyPair()).publicKey;
    const two = await age.identityToRecipient(await age.generateX25519Identity());
    expect(parsePublicKeys(undefined)).toEqual([]);
    expect(parsePublicKeys("")).toEqual([]);
    expect(parsePublicKeys(one)).toEqual([one]);
    expect(parsePublicKeys(` ${one}, ${two}\n`)).toEqual([one, two]);
    expect(parsePublicKeys(`${one} ${two}`)).toEqual([one, two]);
  });

  it("refuses a private key loudly: it must never be on the server", async () => {
    const { privateKey } = await generateKeyPair();
    expect(() => parsePublicKeys(privateKey)).toThrow(/PRIVATE key.*never be on the server/);
    expect(() => parsePublicKeys(privateKey)).toThrow(expect.objectContaining({ code: "PRIVATE_KEY_ON_SERVER" }));
    expect(() => parsePublicKeys("age1notakey")).toThrow(expect.objectContaining({ code: "INVALID_PUBLIC_KEY" }));
    expect(() => parsePublicKeys("hello")).toThrow(expect.objectContaining({ code: "INVALID_PUBLIC_KEY" }));
  });
});

describe("private keys for opening a backup", () => {
  it("explain what is wrong with what was given", async () => {
    const { publicKey } = await generateKeyPair();
    expect(() => parsePrivateKeys("")).toThrow(expect.objectContaining({ code: "NO_PRIVATE_KEY" }));
    expect(() => parsePrivateKeys("# only a comment\n")).toThrow(expect.objectContaining({ code: "NO_PRIVATE_KEY" }));
    expect(() => parsePrivateKeys(publicKey)).toThrow(expect.objectContaining({ code: "PUBLIC_KEY_GIVEN" }));
    expect(() => parsePrivateKeys("AGE-SECRET-KEY-1NOPE")).toThrow(
      expect.objectContaining({ code: "INVALID_PRIVATE_KEY" }),
    );
  });
});

describe("encrypting a backup", () => {
  const data = randomBytes(300 * 1024 + 7); // several 64 KiB pieces and a short last one

  it("round-trips through the streams, and the file starts like every age file", async () => {
    const pair = await generateKeyPair();
    const ciphertext = await encrypt(data, [pair.publicKey]);
    expect(ciphertext.subarray(0, AGE_FILE_MAGIC.length).toString("latin1")).toBe(AGE_FILE_MAGIC);
    expect(ciphertext.includes(data.subarray(1000, 1100))).toBe(false);
    expect((await decrypt(ciphertext, [pair.privateKey])).equals(data)).toBe(true);
  });

  it("can be opened by any one of several keys, including plain X25519 keys", async () => {
    const first = await generateKeyPair();
    const x25519 = await age.generateX25519Identity();
    const ciphertext = await encrypt(data, [first.publicKey, await age.identityToRecipient(x25519)]);
    expect((await decrypt(ciphertext, [first.privateKey])).equals(data)).toBe(true);
    expect((await decrypt(ciphertext, [x25519])).equals(data)).toBe(true);
  });

  it("refuses the wrong key before returning anything, and a damaged or cut-off file while reading", async () => {
    const pair = await generateKeyPair();
    const ciphertext = await encrypt(data, [pair.publicKey]);
    const other = await generateKeyPair();
    await expect(decrypt(ciphertext, [other.privateKey])).rejects.toMatchObject({ code: "WRONG_PRIVATE_KEY" });

    const damaged = Buffer.from(ciphertext);
    damaged[damaged.length - 5000]! ^= 1;
    const damagedError = await decrypt(damaged, [pair.privateKey]).catch((error: unknown) => error);
    expect(explainDecryptError(damagedError)).toMatchObject({ code: "DAMAGED_BACKUP" });

    const cutOff = ciphertext.subarray(0, ciphertext.length - 70_000);
    const cutOffError = await decrypt(cutOff, [pair.privateKey]).catch((error: unknown) => error);
    expect(explainDecryptError(cutOffError)).toMatchObject({ code: "DAMAGED_BACKUP" });
  });

  it("needs at least one public key", async () => {
    await expect(encryptStream(streamOf(data), [])).rejects.toMatchObject({ code: "NO_PUBLIC_KEY" });
  });

  it("is recognised from the file's first bytes", async () => {
    const pair = await generateKeyPair();
    const encryptedFile = path.join(tmp, "a.dump.age");
    writeFileSync(encryptedFile, await encrypt(data, [pair.publicKey]));
    const plainFile = path.join(tmp, "a.dump");
    writeFileSync(plainFile, Buffer.concat([Buffer.from("PGDMP"), data]));
    const shortFile = path.join(tmp, "short");
    writeFileSync(shortFile, "age");
    expect(await isEncryptedBackup(encryptedFile)).toBe(true);
    expect(await isEncryptedBackup(plainFile)).toBe(false);
    expect(await isEncryptedBackup(shortFile)).toBe(false);
  });
});

describe("script helpers", () => {
  it("treat a setting that is empty in the environment as off, without falling back to .env", () => {
    process.env.SAREE_UNIT_ENV_PROBE = "";
    expect(readEnvValue("SAREE_UNIT_ENV_PROBE")).toBeNull();
    process.env.SAREE_UNIT_ENV_PROBE = "on";
    expect(readEnvValue("SAREE_UNIT_ENV_PROBE")).toBe("on");
    delete process.env.SAREE_UNIT_ENV_PROBE;
  });

  it("read options and file names, ignoring the `--` that pnpm passes on", () => {
    const options = { yes: { type: "boolean" }, "key-file": { type: "string" } } as const;
    expect(cliArgs(options, ["--", "file.dump.age", "--key-file", "k.txt", "--yes"])).toMatchObject({
      values: { yes: true, "key-file": "k.txt" },
      positionals: ["file.dump.age"],
    });
    expect(() => cliArgs(options, ["--force"])).toThrow();
  });

  it("read when a backup was made from its name, and describe a restored database", () => {
    expect(backupTimeFromName("/x/saree-saree_dev-2026-11-27T21-05-09.dump.age")).toEqual(
      new Date("2026-11-27T21:05:09Z"),
    );
    expect(backupTimeFromName("saree-saree_dev-2026-11-27T21-05-09.dump")).toEqual(new Date("2026-11-27T21:05:09Z"));
    expect(backupTimeFromName("downloaded.bin")).toBeNull();
    expect(
      describeSummary({
        orders: 123_456,
        newestOrder: new Date("2026-11-26T14:03:00Z"),
        customers: 1,
        products: 25,
        invoices: 0,
        migration: "20261127200100_security_alerts_without_order",
      }),
    ).toEqual([
      "  It holds 1,23,456 orders, 1 customer, 25 products, 0 invoices.",
      "  Newest order: 2026-11-26 14:03 UTC.",
      "  Database version: 20261127200100_security_alerts_without_order.",
    ]);
    expect(
      describeSummary({
        orders: null,
        newestOrder: null,
        customers: null,
        products: null,
        invoices: null,
        migration: null,
      }),
    ).toEqual(["  It holds no shop tables."]);
  });
});
