import { describe, expect, it } from "vitest";

import {
  createPasswordFormSchema,
  EMPTY_PASSWORD_FORM,
  passwordPolicyChecks,
} from "@/app/(admin)/admin/settings/_components/password-form-model";

const schema = createPasswordFormSchema("owner@sundari.in");

function issuesOf(values: Partial<typeof EMPTY_PASSWORD_FORM>): Record<string, string[]> {
  const result = schema.safeParse({ ...EMPTY_PASSWORD_FORM, ...values });
  if (result.success) return {};
  const issues: Record<string, string[]> = {};
  for (const issue of result.error.issues) (issues[issue.path.join(".")] ??= []).push(issue.message);
  return issues;
}

describe("change password form", () => {
  it("accepts a strong new password that is confirmed", () => {
    expect(
      issuesOf({ currentPassword: "old secret", newPassword: "Saree-shop-2026", confirmPassword: "Saree-shop-2026" }),
    ).toEqual({});
  });

  it("uses the API rules and messages", () => {
    expect(issuesOf({ newPassword: "short1", confirmPassword: "short1" })).toEqual({
      currentPassword: ["Enter your current password."],
      newPassword: ["Use at least 12 characters."],
    });
    expect(issuesOf({ currentPassword: "x", newPassword: "aaaaaaaaaaaa", confirmPassword: "aaaaaaaaaaaa" })).toEqual({
      newPassword: ["Use a less repetitive password.", "Mix letters with numbers or symbols."],
    });
    expect(
      issuesOf({
        currentPassword: "Saree-shop-2026",
        newPassword: "Saree-shop-2026",
        confirmPassword: "Saree-shop-2026",
      }),
    ).toEqual({ newPassword: ["The new password must be different from the current password."] });
    const tooLong = `Ab1-${"wxyz".repeat(32)}`; // 132 varied characters
    expect(issuesOf({ currentPassword: "x", newPassword: tooLong, confirmPassword: tooLong })).toEqual({
      newPassword: ["Use at most 128 characters."],
    });
  });

  it("rejects the email address as the password, like the API", () => {
    expect(
      issuesOf({ currentPassword: "x", newPassword: "Owner@Sundari.in", confirmPassword: "Owner@Sundari.in" }),
    ).toEqual({ newPassword: ["The password must not be your email address."] });
  });

  it("requires the confirmation to match", () => {
    expect(issuesOf({ currentPassword: "x", newPassword: "Saree-shop-2026" })).toEqual({
      confirmPassword: ["Enter the new password again."],
    });
    expect(
      issuesOf({ currentPassword: "x", newPassword: "Saree-shop-2026", confirmPassword: "Saree-shop-2025" }),
    ).toEqual({
      confirmPassword: ["The two new passwords do not match."],
    });
  });

  it("shows the policy as a live checklist", () => {
    expect(passwordPolicyChecks("").map((check) => check.met)).toEqual([false, false, false]);
    expect(passwordPolicyChecks("abcdefghijkl").map((check) => check.met)).toEqual([true, false, true]);
    expect(passwordPolicyChecks("Saree-shop-2026").every((check) => check.met)).toBe(true);
    expect(passwordPolicyChecks("x").map((check) => check.label)).toEqual([
      "12 to 128 characters",
      "Letters mixed with numbers or symbols",
      "At least 5 different characters",
    ]);
  });
});
