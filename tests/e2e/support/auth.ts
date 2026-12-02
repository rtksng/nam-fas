import { readFileSync } from "node:fs";

import { expect, type Page } from "@playwright/test";

import { CREDENTIALS_FILE } from "./env";

export function e2eCredentials(): { email: string; password: string } {
  return JSON.parse(readFileSync(CREDENTIALS_FILE, "utf8")) as { email: string; password: string };
}

/** Signs in through the real login form. */
export async function signIn(page: Page, callbackPath = "/admin/dashboard"): Promise<void> {
  const { email, password } = e2eCredentials();
  await page.goto(`/login?callbackUrl=${encodeURIComponent(callbackPath)}`);
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/password/i).fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(new RegExp(callbackPath.replace(/[/]/g, "\\/")));
}
