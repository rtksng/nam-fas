import { expect, test, type Page } from "@playwright/test";

/**
 * The shop's pages (storefront step 8) in a production build, signed out, at desktop and phone width:
 * no console error, uncaught page error, 5xx answer or page-wide sideways scrolling. Then a visitor adds
 * a saree to the cart and checkout sends them to sign in (customer sign-in is off on this server: the
 * page says so). The product is the one the order-flow spec created earlier in the run.
 */

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "phone", width: 390, height: 844 },
] as const;

async function firstProductSlug(page: Page): Promise<string | null> {
  const response = await page.request.get("/api/public/products");
  const body = (await response.json()) as { data: { slug: string; category: { slug: string } }[] };
  return body.data[0]?.slug ?? null;
}

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("console", (message) => {
    // The header links to the account and cart; nothing else may fail.
    if (message.type() === "error") problems.push(`${page.url()} console: ${message.text()}`);
  });
  page.on("pageerror", (error) => problems.push(`${page.url()} page error: ${error.message}`));
  page.on("response", (response) => {
    if (response.status() >= 500) problems.push(`${response.status()} ${response.url()}`);
  });
  return problems;
}

test.describe.configure({ mode: "serial" });

for (const viewport of VIEWPORTS) {
  test(`the shop's pages render cleanly on ${viewport.name} (${viewport.width} px)`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const problems = watch(page);
    const slug = await firstProductSlug(page);
    const categories = (await (await page.request.get("/api/public/categories")).json()) as {
      data: { slug: string }[];
    };
    const paths = [
      "/",
      "/sarees",
      "/sarees?q=silk&sort=price_asc",
      "/sarees?fabric=Silk&fabric=Cotton&color=Red&sort=price_desc",
      "/sarees?featured=1",
      ...(categories.data[0] ? [`/category/${categories.data[0].slug}`] : []),
      ...(slug ? [`/sarees/${slug}`] : []),
      "/cart",
      "/sign-in",
      "/shipping",
      "/returns",
      "/contact",
      "/privacy",
      "/terms",
    ];
    for (const path of paths) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(200);
      await expect(page.locator("main h1").first(), path).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
    }
    expect(problems).toEqual([]);
  });
}

test("a visitor adds a saree to the cart, and checkout asks them to sign in", async ({ page }) => {
  const problems = watch(page);
  const slug = await firstProductSlug(page);
  test.skip(!slug, "no product on sale");
  await page.goto(`/sarees/${slug}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const add = page.getByRole("button", { name: "Add to cart" });
  test.skip((await add.count()) === 0, "the product is sold out");
  await add.click();
  await expect(page.getByText("Added to your cart").first()).toBeVisible();
  await expect(page.getByRole("link", { name: /^Cart, 1 item$/ })).toBeVisible();

  await page.goto("/cart");
  await expect(page.getByRole("heading", { name: "Summary" })).toBeVisible();
  await expect(page.getByText("Total", { exact: true }).first()).toBeVisible();
  await page.getByRole("link", { name: "Go to checkout" }).click();
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fcheckout$/);
  await expect(page.getByText("Signing in is not available at the moment")).toBeVisible();
  expect(problems).toEqual([]);
});

test("unknown sarees get the shop's not-found page; robots.txt and the sitemap list the shop", async ({
  page,
  request,
}) => {
  const missing = await page.goto("/sarees/no-such-saree");
  expect(missing?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "We could not find that page" })).toBeVisible();
  await expect(page).toHaveTitle(/^Page not found/);
  // Any other address: the same page, inside the shop's header and footer; the API answers in JSON.
  const unknown = await page.goto("/no-such-page/at-all");
  expect(unknown?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "We could not find that page" })).toBeVisible();
  await expect(page).toHaveTitle(/^Page not found/);
  await expect(page.getByRole("contentinfo")).toBeVisible();
  const api = await request.get("/api/no-such-endpoint");
  expect(api.status()).toBe(404);
  expect(((await api.json()) as { error: { code: string } }).error.code).toBe("NOT_FOUND");

  const robots = await (await request.get("/robots.txt")).text();
  expect(robots).toContain("Allow: /");
  expect(robots).toContain("Disallow: /account");
  expect(robots).toMatch(/Sitemap: http:\/\/localhost:\d+\/sitemap\.xml/);
  const sitemap = await (await request.get("/sitemap.xml")).text();
  expect(sitemap).toContain("/sarees</loc>");
  const slug = await firstProductSlug(page);
  if (slug) expect(sitemap).toContain(`/sarees/${slug}</loc>`);
});

test("shop pages may load Razorpay Checkout and the bot check; admin pages may not", async ({ request }) => {
  const shop = (await request.get("/")).headers()["content-security-policy"] ?? "";
  expect(shop).toContain("https://checkout.razorpay.com");
  expect(shop).toContain("https://challenges.cloudflare.com");
  const login = (await request.get("/login")).headers()["content-security-policy"] ?? "";
  expect(login).not.toContain("razorpay");
});
