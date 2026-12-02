import { expect, test } from "@playwright/test";

import { e2eCredentials, signIn } from "./support/auth";

test.describe("authentication", () => {
  test("sends a signed-out visitor to the login page and back to the requested page", async ({ page }) => {
    await page.goto("/admin/orders");
    await expect(page).toHaveURL(/\/login\?callbackUrl=%2Fadmin%2Forders/);

    const { email, password } = e2eCredentials();
    await page.getByLabel(/email/i).fill(email);
    await page.getByLabel(/password/i).fill(password);
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page).toHaveURL(/\/admin\/orders$/);
  });

  test("rejects a wrong password with a generic message", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel(/email/i).fill(e2eCredentials().email);
    await page.getByLabel(/password/i).fill("not-the-right-password-123");
    await page.getByRole("button", { name: /sign in/i }).click();

    // Next.js renders its own (empty) route announcer with role="alert" too: match ours by its text.
    await expect(page.getByRole("alert").filter({ hasText: /invalid email or password/i })).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });

  test("ignores external callback URLs after signing in", async ({ page }) => {
    const { email, password } = e2eCredentials();
    await page.goto(`/login?callbackUrl=${encodeURIComponent("https://evil.example/admin")}`);
    await page.getByLabel(/email/i).fill(email);
    await page.getByLabel(/password/i).fill(password);
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page).toHaveURL(/localhost:\d+\/admin\/dashboard/);
  });

  test("signs out and protects the admin pages again", async ({ page }) => {
    await signIn(page);
    await page.getByRole("button", { name: /account menu/i }).click();
    await page.getByRole("menuitem", { name: /sign out/i }).click();
    await expect(page).toHaveURL(/\/login/);

    await page.goto("/admin/dashboard");
    await expect(page).toHaveURL(/\/login/);
    const api = await page.request.get("/api/v1/orders");
    expect(api.status()).toBe(401);
  });
});
