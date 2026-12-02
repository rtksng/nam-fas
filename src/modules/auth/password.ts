import "server-only";

import { hash, verify } from "@node-rs/argon2";

/**
 * Argon2id password hashing (OWASP recommended parameters: m=19 MiB, t=2, p=1).
 * The encoded hash embeds its parameters, so they can be raised later without breaking old hashes.
 */
const ARGON2_OPTIONS = {
  /** Argon2id (Algorithm.Argon2id = 2; const enums cannot be imported with isolatedModules). */
  algorithm: 2,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

let dummyHashPromise: Promise<string> | undefined;

/** Burns comparable CPU time when the account does not exist (prevents user enumeration by timing). */
export async function verifyAgainstDummyHash(password: string): Promise<void> {
  dummyHashPromise ??= hashPassword("dummy-password-for-timing-equalization");
  await verifyPassword(await dummyHashPromise, password);
}
