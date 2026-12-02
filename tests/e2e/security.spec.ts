import { expect, test } from "@playwright/test";

import { e2eCredentials, signIn } from "./support/auth";

test.describe("security boundaries", () => {
  test("admin APIs require a session and never leak internals", async ({ request }) => {
    const response = await request.get("/api/v1/orders");
    expect(response.status()).toBe(401);
    const body = (await response.json()) as { error: { code: string; message: string; requestId: string } };
    expect(body.error.code).toBe("UNAUTHENTICATED");
    expect(body.error.requestId).toBeTruthy();
    expect(JSON.stringify(body)).not.toMatch(/stack|prisma|postgres|select /i);
  });

  test("Auth.js's own sign-in endpoint does not accept an email and password", async ({ request }) => {
    // The sign-in page checks the password (and the two-step code) itself; Auth.js only takes its ticket.
    const { email, password } = e2eCredentials();
    const { csrfToken } = (await (await request.get("/api/auth/csrf")).json()) as { csrfToken: string };
    const response = await request.post("/api/auth/callback/credentials", {
      form: { csrfToken, email, password, callbackUrl: "/admin/dashboard" },
      maxRedirects: 0,
    });
    // Refused by `authorize` itself (not by the CSRF check), and no session cookie.
    expect(response.headers()["location"] ?? "").toContain("error=CredentialsSignin");
    expect(response.headers()["set-cookie"] ?? "").not.toContain("authjs.session-token=");
    expect((await request.get("/api/v1/orders")).status()).toBe(401);
  });

  test("rejects cross-origin writes even with a valid session", async ({ page }) => {
    await signIn(page);
    const response = await page.request.post("/api/v1/categories", {
      headers: { origin: "https://evil.example" },
      data: { name: "Cross-site category" },
    });
    expect(response.status()).toBe(403);
  });

  test("sends security headers with a fresh CSP nonce per request", async ({ request }) => {
    const first = await request.get("/login");
    const second = await request.get("/login");
    const csp = first.headers()["content-security-policy"] ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toMatch(/'nonce-[A-Za-z0-9+/=_-]+'/);
    expect(csp).not.toBe(second.headers()["content-security-policy"]);
    expect(first.headers()["x-content-type-options"]).toBe("nosniff");
    expect(first.headers()["x-frame-options"]).toBe("DENY");
    expect(first.headers()["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(first.headers()["x-powered-by"]).toBeUndefined();
  });

  test("never serves private files or paths outside the storage root", async ({ request }) => {
    expect((await request.get("/media/private/labels/anything.pdf")).status()).toBe(404);
    expect((await request.get("/media/..%2F.env")).status()).toBe(404);
    expect((await request.get("/media/products/not-an-image.txt")).status()).toBe(404);
  });

  test("health check reports the database without exposing configuration", async ({ request }) => {
    const response = await request.get("/api/health");
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ status: "ok", database: "ok" });
  });

  test("the Razorpay webhook needs no session but takes nothing while it is not set up", async ({ request }) => {
    // The e2e server has no Razorpay keys or webhook secret: the path answers 404 before reading the body.
    const response = await request.post("/api/webhooks/razorpay", {
      headers: { "content-type": "application/json", "x-razorpay-signature": "0".repeat(64) },
      data: JSON.stringify({ event: "payment_link.paid", payload: {} }),
    });
    expect(response.status()).toBe(404);
    expect(JSON.stringify(await response.json())).not.toMatch(/stack|prisma|secret/i);
    // Whether online payments are set up is for the signed-in admin only.
    expect((await request.get("/api/v1/payments/razorpay")).status()).toBe(401);
  });

  test("the public catalog answers without a session and shows nothing internal", async ({ request }) => {
    // The order-flow spec created an active product earlier in the run.
    const listed = await request.get("/api/public/products");
    expect(listed.status()).toBe(200);
    const body = (await listed.json()) as { data: { slug: string }[]; meta: { pageSize: number } };
    expect(body.meta.pageSize).toBe(24);
    const answers = [JSON.stringify(body)];
    for (const path of ["/api/public/shop", "/api/public/categories", "/api/public/filters"]) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(200);
      answers.push(await response.text());
    }
    const first = body.data[0];
    if (first) {
      const page = await request.get(`/api/public/products/${first.slug}`);
      expect(page.status()).toBe(200);
      answers.push(await page.text());
    }
    for (const answer of answers) {
      expect(answer).not.toMatch(/costPrice|cost_price|productCode|"sku"|physical|reserved|damaged|emailNotifications/);
    }
    expect((await request.get("/api/public/delivery?pincode=123")).status()).toBe(400);
  });
});
