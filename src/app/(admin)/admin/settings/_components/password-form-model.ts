/**
 * Change-password form model (pure, client-safe): the API's own rules (`changePasswordSchema`: current
 * password present, new password 12–128 characters, varied, letters mixed with numbers or symbols,
 * different from the current one) plus the confirmation field and the "not your email address" rule the
 * server also enforces.
 */
import { z } from "zod";

import { PASSWORD_POLICY } from "@/config/constants";
import { changePasswordSchema } from "@/modules/auth/auth.schemas";

export interface PasswordFormValues {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export const EMPTY_PASSWORD_FORM: PasswordFormValues = { currentPassword: "", newPassword: "", confirmPassword: "" };

export function createPasswordFormSchema(email: string) {
  return z
    .object({ currentPassword: z.string(), newPassword: z.string(), confirmPassword: z.string() })
    .superRefine((values, ctx) => {
      const parsed = changePasswordSchema.safeParse({
        currentPassword: values.currentPassword,
        newPassword: values.newPassword,
      });
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          ctx.addIssue({ code: "custom", path: issue.path.map((key) => String(key)), message: issue.message });
        }
      }
      if (email && values.newPassword.trim().toLowerCase() === email.trim().toLowerCase()) {
        ctx.addIssue({
          code: "custom",
          path: ["newPassword"],
          message: "The password must not be your email address.",
        });
      }
      if (!values.confirmPassword) {
        ctx.addIssue({ code: "custom", path: ["confirmPassword"], message: "Enter the new password again." });
      } else if (values.confirmPassword !== values.newPassword) {
        ctx.addIssue({ code: "custom", path: ["confirmPassword"], message: "The two new passwords do not match." });
      }
    });
}

export interface PasswordPolicyCheck {
  id: "length" | "mix" | "variety";
  label: string;
  met: boolean;
}

/** The password policy as a checklist for the new password being typed (same rules as the API). */
export function passwordPolicyChecks(password: string): PasswordPolicyCheck[] {
  return [
    {
      id: "length",
      label: `${PASSWORD_POLICY.minLength} to ${PASSWORD_POLICY.maxLength} characters`,
      met: password.length >= PASSWORD_POLICY.minLength && password.length <= PASSWORD_POLICY.maxLength,
    },
    {
      id: "mix",
      label: "Letters mixed with numbers or symbols",
      met: /[A-Za-z]/.test(password) && /[^A-Za-z]/.test(password),
    },
    { id: "variety", label: "At least 5 different characters", met: new Set(password).size >= 5 },
  ];
}
