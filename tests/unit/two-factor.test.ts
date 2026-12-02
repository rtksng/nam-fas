import { afterEach, describe, expect, it } from "vitest";

import { resetEnvCache } from "@/config/env";
import { openSecret, sealSecret } from "@/lib/auth/secret-box";
import {
  base32Decode,
  base32Encode,
  formatTotpSecret,
  generateTotpSecret,
  hotp,
  totpCode,
  totpStep,
  totpUri,
  verifyTotp,
} from "@/lib/auth/totp";
import { loginTicketSchema, twoFactorEnableSchema } from "@/modules/auth/auth.schemas";
import {
  generateRecoveryCode,
  generateRecoveryCodes,
  hashRecoveryCode,
  looksLikeRecoveryCode,
  normalizeRecoveryCode,
  RECOVERY_CODE_COUNT,
} from "@/modules/auth/recovery-codes";
import { parseSecondFactorCode } from "@/modules/auth/second-factor";

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in ORIGINAL_ENV)) delete process.env[key];
  Object.assign(process.env, ORIGINAL_ENV);
  resetEnvCache();
});

/** The RFC 4226 / RFC 6238 test secret (SHA-1). */
const RFC_SECRET = Buffer.from("12345678901234567890", "ascii");

describe("HOTP and TOTP (RFC 4226 and RFC 6238)", () => {
  it("matches the RFC 4226 HOTP test values", () => {
    const expected = [
      "755224",
      "287082",
      "359152",
      "969429",
      "338314",
      "254676",
      "287922",
      "162583",
      "399871",
      "520489",
    ];
    expect(expected.map((_, counter) => hotp(RFC_SECRET, counter))).toEqual(expected);
  });

  it("matches the RFC 6238 SHA-1 test values (8 digits)", () => {
    const vectors: [number, string][] = [
      [59, "94287082"],
      [1_111_111_109, "07081804"],
      [1_111_111_111, "14050471"],
      [1_234_567_890, "89005924"],
      [2_000_000_000, "69279037"],
      [20_000_000_000, "65353130"],
    ];
    for (const [seconds, code] of vectors) {
      expect(hotp(RFC_SECRET, totpStep(seconds * 1000), 8)).toBe(code);
    }
  });

  it("uses 30-second steps and 6-digit codes", () => {
    expect(totpStep(0)).toBe(0);
    expect(totpStep(29_999)).toBe(0);
    expect(totpStep(30_000)).toBe(1);
    expect(totpCode(RFC_SECRET, 1)).toBe("287082");
  });
});

describe("verifyTotp", () => {
  const secret = generateTotpSecret();
  const now = 1_800_000_000_000;
  const step = totpStep(now);

  it("accepts the current code and one step either side, and says which step it was", () => {
    expect(verifyTotp(secret, totpCode(secret, step), { nowMs: now })).toBe(step);
    expect(verifyTotp(secret, totpCode(secret, step - 1), { nowMs: now })).toBe(step - 1);
    expect(verifyTotp(secret, totpCode(secret, step + 1), { nowMs: now })).toBe(step + 1);
  });

  it("rejects codes further away, wrong codes and anything that is not 6 digits", () => {
    expect(verifyTotp(secret, totpCode(secret, step - 2), { nowMs: now })).toBeNull();
    expect(verifyTotp(secret, totpCode(secret, step + 2), { nowMs: now })).toBeNull();
    const wrong = String((Number(totpCode(secret, step)) + 1) % 1_000_000).padStart(6, "0");
    const nearby = [step - 1, step, step + 1].map((value) => totpCode(secret, value));
    if (!nearby.includes(wrong)) expect(verifyTotp(secret, wrong, { nowMs: now })).toBeNull();
    for (const bad of ["", "12345", "1234567", "12 3456", "abcdef"]) {
      expect(verifyTotp(secret, bad, { nowMs: now })).toBeNull();
    }
  });

  it("never accepts the last used step again, or any older one", () => {
    const code = totpCode(secret, step);
    expect(verifyTotp(secret, code, { nowMs: now, lastUsedStep: step })).toBeNull();
    expect(verifyTotp(secret, totpCode(secret, step - 1), { nowMs: now, lastUsedStep: step - 1 })).toBeNull();
    expect(verifyTotp(secret, totpCode(secret, step + 1), { nowMs: now, lastUsedStep: step })).toBe(step + 1);
  });
});

describe("base32 and the authenticator address", () => {
  it("encodes and decodes the RFC 4648 test values (without padding)", () => {
    const vectors: [string, string][] = [
      ["", ""],
      ["f", "MY"],
      ["fo", "MZXQ"],
      ["foo", "MZXW6"],
      ["foob", "MZXW6YQ"],
      ["fooba", "MZXW6YTB"],
      ["foobar", "MZXW6YTBOI"],
    ];
    for (const [plain, encoded] of vectors) {
      expect(base32Encode(Buffer.from(plain))).toBe(encoded);
      expect(base32Decode(encoded).toString()).toBe(plain);
    }
  });

  it("reads typed keys: lower case, spaces, dashes and padding are fine; other characters are not", () => {
    const secret = generateTotpSecret();
    const formatted = formatTotpSecret(secret);
    expect(formatted).toMatch(/^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/);
    expect(base32Decode(formatted.toLowerCase())).toEqual(secret);
    expect(base32Decode(`${base32Encode(secret)}====`)).toEqual(secret);
    expect(() => base32Decode("MZXW1")).toThrow();
  });

  it("builds an otpauth:// address with every part percent-encoded", () => {
    const uri = totpUri(RFC_SECRET, { issuer: "Silk & Co admin", accountName: "owner+shop@example.com" });
    expect(uri).toBe(
      "otpauth://totp/Silk%20%26%20Co%20admin:owner%2Bshop%40example.com" +
        `?secret=${base32Encode(RFC_SECRET)}&issuer=Silk%20%26%20Co%20admin&algorithm=SHA1&digits=6&period=30`,
    );
  });
});

describe("sealed secrets (AES-256-GCM)", () => {
  function useKey(fill: number) {
    process.env.ADMIN_TOTP_KEY = Buffer.alloc(32, fill).toString("base64url");
    resetEnvCache();
  }

  it("opens only for the record it was sealed for", () => {
    useKey(1);
    const secret = generateTotpSecret();
    const sealed = sealSecret(secret, "admin:a");
    expect(sealed).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(sealed).not.toContain(base32Encode(secret));
    expect(openSecret(sealed, "admin:a")).toEqual(secret);
    expect(() => openSecret(sealed, "admin:b")).toThrow();
  });

  it("uses a fresh IV every time", () => {
    useKey(1);
    const secret = generateTotpSecret();
    expect(sealSecret(secret, "admin:a")).not.toBe(sealSecret(secret, "admin:a"));
  });

  it("refuses changed, cut-short or foreign values", () => {
    useKey(1);
    const sealed = sealSecret(generateTotpSecret(), "admin:a");
    const [version, iv, ciphertext, tag] = sealed.split(".") as [string, string, string, string];
    const flip = (part: string) => {
      const bytes = Buffer.from(part, "base64url");
      bytes[0] = bytes[0]! ^ 1;
      return bytes.toString("base64url");
    };
    expect(() => openSecret([version, iv, flip(ciphertext), tag].join("."), "admin:a")).toThrow();
    expect(() => openSecret([version, iv, ciphertext, flip(tag)].join("."), "admin:a")).toThrow();
    expect(() => openSecret([version, flip(iv), ciphertext, tag].join("."), "admin:a")).toThrow();
    // A shortened tag is refused outright (GCM would otherwise accept truncated tags).
    const shortTag = Buffer.from(tag, "base64url").subarray(0, 8).toString("base64url");
    expect(() => openSecret([version, iv, ciphertext, shortTag].join("."), "admin:a")).toThrow(/Malformed/);
    expect(() => openSecret(["v2", iv, ciphertext, tag].join("."), "admin:a")).toThrow(/Unsupported/);
    expect(() => openSecret("not-a-sealed-value", "admin:a")).toThrow();
  });

  it("does not open with another key (ADMIN_TOTP_KEY changed)", () => {
    useKey(1);
    const sealed = sealSecret(generateTotpSecret(), "admin:a");
    useKey(2);
    expect(() => openSecret(sealed, "admin:a")).toThrow();
  });

  it("derives a development key from AUTH_SECRET when ADMIN_TOTP_KEY is empty", () => {
    process.env.ADMIN_TOTP_KEY = "";
    resetEnvCache();
    const secret = generateTotpSecret();
    expect(openSecret(sealSecret(secret, "admin:a"), "admin:a")).toEqual(secret);
  });
});

describe("recovery codes", () => {
  it("makes 10 different codes of 16 Crockford base32 characters", () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const code of codes) expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
  });

  it("reads typed codes the forgiving Crockford way", () => {
    const code = generateRecoveryCode();
    const canonical = code.replace(/-/g, "");
    expect(normalizeRecoveryCode(code)).toBe(canonical);
    expect(normalizeRecoveryCode(` ${code.toLowerCase().replace(/-/g, " ")} `)).toBe(canonical);
    expect(normalizeRecoveryCode("OIL0-0000-0000-0000")).toBe("0110000000000000");
    expect(normalizeRecoveryCode("ABCD-EFGH-JKMN-PQRU")).toBeNull(); // U is not in the alphabet
    expect(normalizeRecoveryCode("ABCD-EFGH-JKMN")).toBeNull();
    expect(looksLikeRecoveryCode("123456")).toBe(false);
  });

  it("stores only a hash, the same for every way of typing the code", () => {
    const code = generateRecoveryCode();
    const hash = hashRecoveryCode(normalizeRecoveryCode(code)!);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(code.replace(/-/g, "").toLowerCase());
    expect(hashRecoveryCode(normalizeRecoveryCode(code.toLowerCase())!)).toBe(hash);
    expect(hashRecoveryCode(normalizeRecoveryCode(generateRecoveryCode())!)).not.toBe(hash);
  });
});

describe("second-step input", () => {
  it("tells app codes from recovery codes", () => {
    expect(parseSecondFactorCode("123456")).toEqual({ kind: "TOTP", code: "123456" });
    expect(parseSecondFactorCode(" 123 456 ")).toEqual({ kind: "TOTP", code: "123456" });
    expect(parseSecondFactorCode("123-456")).toEqual({ kind: "TOTP", code: "123456" });
    expect(parseSecondFactorCode("abcd-efgh-jkmn-pqrs")).toEqual({
      kind: "RECOVERY_CODE",
      normalized: "ABCDEFGHJKMNPQRS",
    });
    for (const bad of ["", "12345", "1234567", "hello", "x".repeat(100)]) expect(parseSecondFactorCode(bad)).toBeNull();
  });

  it("lets Auth.js accept nothing but a well-formed ticket", () => {
    expect(loginTicketSchema.safeParse({ email: "owner@example.com", password: "Correct-horse-42!" }).success).toBe(
      false,
    );
    expect(loginTicketSchema.safeParse({ ticket: "short" }).success).toBe(false);
    expect(loginTicketSchema.safeParse({ ticket: "A".repeat(43) }).success).toBe(true);
  });

  it("asks for exactly six digits when turning two-step sign-in on", () => {
    expect(twoFactorEnableSchema.safeParse({ code: "123 456" }).success).toBe(true);
    expect(twoFactorEnableSchema.safeParse({ code: "ABCD-EFGH-JKMN-PQRS" }).success).toBe(false);
    expect(twoFactorEnableSchema.safeParse({ code: "12345" }).success).toBe(false);
  });
});
