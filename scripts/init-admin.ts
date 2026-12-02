/**
 * Secure administrator initialization.
 *
 *   pnpm admin:init                     # interactive: prompts for email, name and password (hidden)
 *   pnpm admin:init --reset-password    # sets a new password for the existing admin and revokes sessions
 *   pnpm admin:init --disable-two-step  # turns two-step sign-in off (phone and recovery codes lost) and
 *                                       # revokes sessions; turn it on again in Settings after signing in
 *
 * Non-interactive (CI / e2e): set ADMIN_EMAIL, ADMIN_NAME and ADMIN_PASSWORD in the environment (first
 * setup only: a reset always asks for the new password, so a setup password left in .env is never
 * quietly made the password again).
 * Exactly one administrator can exist (enforced by a database constraint). Credentials are never
 * hardcoded or logged.
 */
import { randomUUID } from "node:crypto";
import { stdin as input, stdout as output } from "node:process";
import { createInterface } from "node:readline/promises";

import { PrismaPg } from "@prisma/adapter-pg";
import { hash } from "@node-rs/argon2";
import { z } from "zod";

import { PrismaClient } from "../src/generated/prisma/client";

const passwordSchema = z
  .string()
  .min(12, "Use at least 12 characters.")
  .max(128, "Use at most 128 characters.")
  .refine((value) => new Set(value).size >= 5, "Use a less repetitive password.")
  .refine((value) => /[A-Za-z]/.test(value) && /[^A-Za-z]/.test(value), "Mix letters with numbers or symbols.");

const emailSchema = z.email("Enter a valid email address.").trim().toLowerCase();
const nameSchema = z.string().trim().min(1, "Name is required.").max(120);

async function promptHidden(question: string): Promise<string> {
  if (!input.isTTY) {
    throw new Error("Run this in a terminal to type the password (a first setup may set ADMIN_PASSWORD instead).");
  }
  output.write(question);
  input.setRawMode(true);
  input.resume();
  input.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const onData = (char: string) => {
      switch (char) {
        case "\u0003": // Ctrl+C
          input.setRawMode(false);
          input.off("data", onData);
          reject(new Error("Cancelled"));
          return;
        case "\r":
        case "\n":
        case "\u0004":
          input.setRawMode(false);
          input.pause();
          input.off("data", onData);
          output.write("\n");
          resolve(value);
          return;
        case "\u0008":
        case "\u007f":
          value = value.slice(0, -1);
          return;
        default:
          value += char;
      }
    };
    input.on("data", onData);
  });
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input, output });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

async function readPassword(options: { alwaysAsk?: boolean } = {}): Promise<string> {
  if (process.env.ADMIN_PASSWORD && !options.alwaysAsk) return process.env.ADMIN_PASSWORD;
  const first = await promptHidden("Password (min 12 chars): ");
  const second = await promptHidden("Confirm password: ");
  if (first !== second) throw new Error("Passwords do not match.");
  return first;
}

function parseOrExit<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    console.error(`${label}: ${result.error.issues.map((issue) => issue.message).join(" ")}`);
    process.exit(1);
  }
  return result.data;
}

function hashPassword(password: string): Promise<string> {
  return hash(password, {
    algorithm: 2 /* Argon2id */,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
    outputLen: 32,
  });
}

/**
 * A security alert to the admin's email for a change made on the server, written straight into the
 * email outbox (the running app's sender delivers it within seconds). Only when email is set up.
 */
function securityAlertRows(
  prisma: PrismaClient,
  toEmail: string,
  kind: "PASSWORD_RESET_ON_SERVER" | "TWO_FACTOR_RESET_ON_SERVER",
  at: Date,
) {
  if (!process.env.SMTP_HOST?.trim() || !process.env.EMAIL_FROM?.trim()) return [];
  return [
    prisma.emailMessage.create({
      data: {
        type: "SECURITY_ALERT",
        toEmail,
        payload: {
          kind,
          at: at.toISOString(),
          ip: null,
          device: null,
          method: null,
          recoveryCodesLeft: null,
          where: null,
        },
        dedupeKey: `SECURITY_ALERT:${kind}:${randomUUID()}`,
      },
    }),
  ];
}

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("DATABASE_URL is not set.");
    process.exit(1);
  }
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString, options: "-c TimeZone=UTC" }) });
  const resetPassword = process.argv.includes("--reset-password");
  const disableTwoStep = process.argv.includes("--disable-two-step");

  try {
    const existing = await prisma.admin.findFirst();

    if (disableTwoStep) {
      if (!existing) {
        console.error("No administrator exists yet. Run `pnpm admin:init` first.");
        process.exit(1);
      }
      if (!existing.totpEnabledAt) {
        console.log(`Two-step sign-in is already off for ${existing.email}. Nothing changed.`);
        return;
      }
      const now = new Date();
      await prisma.$transaction([
        prisma.admin.update({
          where: { id: existing.id },
          data: {
            totpSecret: null,
            totpEnabledAt: null,
            totpLastStep: null,
            totpPendingSecret: null,
            totpPendingExpiresAt: null,
            sessionVersion: { increment: 1 },
          },
        }),
        prisma.adminRecoveryCode.deleteMany({ where: { adminId: existing.id } }),
        prisma.adminLoginStep.deleteMany({ where: { adminId: existing.id } }),
        prisma.adminSession.updateMany({ where: { adminId: existing.id, revokedAt: null }, data: { revokedAt: now } }),
        prisma.auditLog.create({
          data: {
            adminId: existing.id,
            action: "auth.two_factor_disabled",
            entityType: "admin",
            entityId: existing.id,
            summary: "Two-step sign-in turned off via init script; all sessions revoked",
          },
        }),
        ...securityAlertRows(prisma, existing.email, "TWO_FACTOR_RESET_ON_SERVER", now),
      ]);
      console.log(`Two-step sign-in is now OFF for ${existing.email}, and every device was signed out.`);
      console.log("Sign in with the password, then turn it on again in Settings → Two-step sign-in.");
      return;
    }

    if (resetPassword) {
      if (!existing) {
        console.error("No administrator exists yet. Run `pnpm admin:init` without --reset-password.");
        process.exit(1);
      }
      // Always typed: a reset is for a forgotten or exposed password, and ADMIN_PASSWORD is the first
      // setup's, possibly still sitting in .env or the shell history.
      if (process.env.ADMIN_PASSWORD) {
        console.warn("ADMIN_PASSWORD is set but not used for a reset: remove it from .env and the environment.");
      }
      const password = parseOrExit(passwordSchema, await readPassword({ alwaysAsk: true }), "Password");
      if (process.env.ADMIN_PASSWORD && password === process.env.ADMIN_PASSWORD) {
        console.error("Choose a new password: this one is the setup password from ADMIN_PASSWORD.");
        process.exit(1);
      }
      const passwordHash = await hashPassword(password);
      const now = new Date();
      await prisma.$transaction([
        prisma.admin.update({
          where: { id: existing.id },
          data: { passwordHash, passwordChangedAt: now, sessionVersion: { increment: 1 } },
        }),
        prisma.adminSession.updateMany({ where: { adminId: existing.id, revokedAt: null }, data: { revokedAt: now } }),
        // A sign-in that is half-way (password checked, code not yet) must not survive the reset.
        prisma.adminLoginStep.deleteMany({ where: { adminId: existing.id } }),
        prisma.auditLog.create({
          data: {
            adminId: existing.id,
            action: "auth.password_changed",
            entityType: "admin",
            entityId: existing.id,
            summary: "Password reset via init script; all sessions revoked",
          },
        }),
        ...securityAlertRows(prisma, existing.email, "PASSWORD_RESET_ON_SERVER", now),
      ]);
      console.log(`Password updated for ${existing.email}. All sessions were revoked.`);
      return;
    }

    if (existing) {
      console.error(`An administrator already exists (${existing.email}). Only one administrator is allowed.`);
      console.error("Use `pnpm admin:init --reset-password` to set a new password.");
      process.exit(1);
    }

    const email = parseOrExit(emailSchema, process.env.ADMIN_EMAIL ?? (await ask("Admin email: ")), "Email");
    const name = parseOrExit(nameSchema, process.env.ADMIN_NAME ?? (await ask("Admin name: ")), "Name");
    const password = parseOrExit(passwordSchema, await readPassword(), "Password");
    if (password.toLowerCase() === email) {
      console.error("Password must not be the email address.");
      process.exit(1);
    }

    const admin = await prisma.admin.create({
      data: { email, name, passwordHash: await hashPassword(password) },
      select: { id: true, email: true },
    });
    await prisma.businessSettings.upsert({
      where: { id: 1 },
      create: { id: 1, shopName: "My Saree Shop" },
      update: {},
    });
    console.log(`Administrator created: ${admin.email}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
