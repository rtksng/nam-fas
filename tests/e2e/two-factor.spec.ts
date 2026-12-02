import { PrismaPg } from "@prisma/adapter-pg";
import { expect, type Page, test } from "@playwright/test";

import { PrismaClient } from "../../src/generated/prisma/client";

import { e2eCredentials, signIn } from "./support/auth";
import { e2eDatabaseUrl } from "./support/env";
import { base32ToBytes, freshCode, refusedCode } from "./support/totp";

/**
 * Two-step sign-in, end to end in the browser: turning it on in Settings, signing in with an app code
 * and with a recovery code, the code step's reload and "Start again", and turning it off.
 */

async function signOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: /account menu/i }).click();
  await page.getByRole("menuitem", { name: /sign out/i }).click();
  await expect(page).toHaveURL(/\/login/);
}

async function enterPassword(page: Page, callbackPath = "/admin/dashboard"): Promise<void> {
  const { email, password } = e2eCredentials();
  await page.goto(`/login?callbackUrl=${encodeURIComponent(callbackPath)}`);
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/password/i).fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page.getByRole("heading", { name: "Two-step sign-in" })).toBeVisible();
}

test.describe.serial("two-step sign-in", () => {
  // Whatever happens above, the next run (and any spec after this one) starts with it off.
  test.afterAll(async () => {
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: e2eDatabaseUrl() }) });
    try {
      await prisma.adminRecoveryCode.deleteMany();
      await prisma.adminLoginStep.deleteMany();
      await prisma.admin.updateMany({
        data: {
          totpSecret: null,
          totpEnabledAt: null,
          totpLastStep: null,
          totpPendingSecret: null,
          totpPendingExpiresAt: null,
        },
      });
    } finally {
      await prisma.$disconnect();
    }
  });

  test("turns on, signs in with an app code and a recovery code, and turns off", async ({ page }) => {
    test.setTimeout(150_000);
    const { password } = e2eCredentials();
    await signIn(page, "/admin/settings");
    const card = page.locator("section#two-step");
    await expect(card.getByText("Off", { exact: true })).toBeVisible();

    // ── Turn on: password → QR code and key → first code → recovery codes.
    await card.getByRole("button", { name: "Turn on two-step sign-in" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Your password").fill("not-the-password-1");
    await dialog.getByRole("button", { name: "Continue" }).click();
    await expect(dialog.getByRole("alert").filter({ hasText: /password is incorrect/i })).toBeVisible();
    await dialog.getByLabel("Your password").fill(password);
    await dialog.getByRole("button", { name: "Continue" }).click();
    await expect(dialog.getByRole("img", { name: /QR code/i })).toBeVisible();
    const secret = base32ToBytes(await dialog.locator("code").innerText());

    let first = await freshCode(secret, null);
    await dialog.getByLabel("6-digit code from the app").fill(first.code);
    await dialog.getByRole("button", { name: "Turn on", exact: true }).click();
    await expect(dialog.getByRole("heading", { name: "Two-step sign-in is on" })).toBeVisible();
    let lastStep = first.step;

    const recoveryCodes = await dialog
      .getByRole("list", { name: "Recovery codes" })
      .getByRole("listitem")
      .allInnerTexts();
    expect(recoveryCodes).toHaveLength(10);
    for (const code of recoveryCodes) expect(code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
    // The codes are shown once: the dialog only closes after "I have saved them".
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Done" })).toBeDisabled();
    await dialog.getByLabel("I have saved these recovery codes somewhere safe").check();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toBeHidden();
    await expect(card.getByText("10 of 10 recovery codes left.")).toBeVisible();

    // ── Sign in: password, a wrong code, a reload and "Start again", then the right code.
    await signOut(page);
    await enterPassword(page, "/admin/orders");
    await page.getByLabel("Code from the app").fill(refusedCode(secret));
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /that code is not right/i })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Two-step sign-in" })).toBeVisible();
    await page.getByRole("button", { name: "Start again" }).click();
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();

    await enterPassword(page, "/admin/orders");
    first = await freshCode(secret, lastStep);
    await page.getByLabel("Code from the app").fill(first.code);
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page).toHaveURL(/\/admin\/orders$/);
    lastStep = first.step;

    // ── Sign in with a recovery code instead of the app.
    await signOut(page);
    await enterPassword(page);
    await page.getByRole("button", { name: "Use a recovery code instead" }).click();
    await page.getByLabel("Recovery code").fill(recoveryCodes[0]!.toLowerCase());
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page).toHaveURL(/\/admin\/dashboard$/);

    // ── A used recovery code does not work again.
    await signOut(page);
    await enterPassword(page);
    await page.getByRole("button", { name: "Use a recovery code instead" }).click();
    await page.getByLabel("Recovery code").fill(recoveryCodes[0]!);
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /works only once/i })).toBeVisible();
    await page.getByLabel("Recovery code").fill(recoveryCodes[1]!);
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page).toHaveURL(/\/admin\/dashboard$/);

    // ── Turn off with the password and a recovery code.
    await page.goto("/admin/settings");
    await expect(card.getByText("8 of 10 recovery codes left.")).toBeVisible();
    await card.getByRole("button", { name: "Turn off" }).click();
    await dialog.getByLabel("Your password").fill(password);
    await dialog.getByLabel("Code from the app, or a recovery code").fill(recoveryCodes[2]!);
    await dialog.getByRole("button", { name: "Turn off" }).click();
    await expect(dialog).toBeHidden();
    await expect(card.getByText("Off", { exact: true })).toBeVisible();

    // Password-only sign-in works again.
    await signOut(page);
    await signIn(page);
  });
});
