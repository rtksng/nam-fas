import { expect, test, type Page } from "@playwright/test";

import { signIn } from "./support/auth";

/**
 * Opens every admin page in a production build, at desktop and phone width, and fails on any console
 * error, uncaught page error, failed API call or page-wide horizontal scrolling. Detail pages use the
 * first product, order and customer that exist (the order-flow spec creates them earlier in the run).
 *
 * One test per width: each keeps its own trace. A single trace of both widths (about 1,200 requests,
 * half of them the router's prefetches) took three minutes to save on a busy machine, and Playwright's
 * teardown then ran out of time after the pages had all passed.
 */

const LIST_PAGES = [
  "/admin/dashboard",
  "/admin/products",
  "/admin/products/new",
  "/admin/products/categories",
  "/admin/inventory",
  "/admin/inventory/adjustments",
  "/admin/inventory/movements",
  "/admin/orders",
  "/admin/orders/new",
  "/admin/orders/cod-settlements",
  "/admin/orders/invoices",
  "/admin/customers",
  "/admin/emails",
  "/admin/emails?tab=types",
  "/admin/home-banners",
  "/admin/settings",
];

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "phone", width: 390, height: 844 },
] as const;

async function firstId(page: Page, path: string): Promise<string | null> {
  const response = await page.request.get(`/api/v1/${path}?page=1&pageSize=1`);
  if (!response.ok()) return null;
  const body = (await response.json()) as { data: { id: string }[] };
  return body.data[0]?.id ?? null;
}

test.describe.configure({ mode: "serial" });

for (const viewport of VIEWPORTS) {
  test(`every admin page renders cleanly on ${viewport.name} (${viewport.width} px)`, async ({ page }) => {
    await checkEveryPage(page, viewport);
  });
}

async function checkEveryPage(page: Page, viewport: (typeof VIEWPORTS)[number]): Promise<void> {
  test.setTimeout(180_000);
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text()} (${page.url()})`);
  });
  page.on("pageerror", (error) => problems.push(`page error: ${error.message} (${page.url()})`));
  page.on("response", (response) => {
    if (response.url().includes("/api/") && response.status() >= 500) {
      problems.push(`HTTP ${response.status()} ${response.url()}`);
    }
  });

  await signIn(page);
  const pages = [...LIST_PAGES];
  const productId = await firstId(page, "products");
  const orderId = await firstId(page, "orders");
  const customerId = await firstId(page, "customers");
  if (productId) pages.push(`/admin/products/${productId}`, `/admin/products/${productId}?tab=images`);
  if (orderId) pages.push(`/admin/orders/${orderId}`);
  if (customerId) pages.push(`/admin/customers/${customerId}`);

  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  for (const path of pages) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 }), `${path} (${viewport.name})`).toBeVisible();
    // Let the page's own queries finish so their errors (if any) are caught here.
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("status", { name: /^Loading/ })).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${path} scrolls sideways at ${viewport.width}px`).toBeLessThanOrEqual(1);
  }

  expect(problems).toEqual([]);
}

test("unknown admin pages and records show a friendly not-found page", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/no-such-page");
  await expect(page.getByText("We couldn't find that page")).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to dashboard" })).toBeVisible();

  await page.goto("/admin/orders/00000000-0000-4000-8000-000000000000");
  await expect(page.getByText(/not found|could not be found/i).first()).toBeVisible();
});
