/**
 * Authentication input validation (client-safe).
 */
import { z } from "zod";

import { PASSWORD_POLICY } from "@/config/constants";

export const loginSchema = z.object({
  email: z.email({ error: "Enter a valid email address." }).trim().toLowerCase().max(254),
  password: z.string().min(1, { error: "Enter your password." }).max(PASSWORD_POLICY.maxLength),
});

export type LoginInput = z.input<typeof loginSchema>;

export const newPasswordSchema = z
  .string()
  .min(PASSWORD_POLICY.minLength, { error: `Use at least ${PASSWORD_POLICY.minLength} characters.` })
  .max(PASSWORD_POLICY.maxLength, { error: `Use at most ${PASSWORD_POLICY.maxLength} characters.` })
  .refine((value) => new Set(value).size >= 5, { error: "Use a less repetitive password." })
  .refine((value) => /[A-Za-z]/.test(value) && /[^A-Za-z]/.test(value), {
    error: "Mix letters with numbers or symbols.",
  });

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, { error: "Enter your current password." }).max(PASSWORD_POLICY.maxLength),
    newPassword: newPasswordSchema,
  })
  .refine((value) => value.currentPassword !== value.newPassword, {
    error: "The new password must be different from the current password.",
    path: ["newPassword"],
  });

export type ChangePasswordInput = z.input<typeof changePasswordSchema>;

/**
 * The only thing Auth.js's Credentials provider accepts: a single-use login ticket that the sign-in
 * page's server action gets after every check passed (never an email and password, see auth.service).
 */
export const loginTicketSchema = z.object({
  ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

const passwordField = z.string().min(1, { error: "Enter your password." }).max(PASSWORD_POLICY.maxLength);

/** A 6-digit app code, or a recovery code where one is accepted (the service tells them apart). */
const secondFactorCodeField = z
  .string()
  .trim()
  .min(1, { error: "Enter the code." })
  .max(64, { error: "That code is too long." });

/** Two-step sign-in set-up, step 1: the password again. */
export const twoFactorSetupSchema = z.object({ password: passwordField });

/** Set-up, step 2: the first code from the app (proves it was added correctly). */
export const twoFactorEnableSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{3}[\s-]?\d{3}$/, { error: "Enter the 6-digit code from your authenticator app." }),
});

/** Turning two-step sign-in off: the password and an app or recovery code. */
export const twoFactorDisableSchema = z.object({ password: passwordField, code: secondFactorCodeField });

/** New recovery codes: an app or recovery code. */
export const recoveryCodesRegenerateSchema = z.object({ code: secondFactorCodeField });
