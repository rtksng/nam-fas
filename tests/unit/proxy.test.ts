import { NextRequest } from "next/server";
import { afterEach, describe, expect, it } from "vitest";

import { config, proxy } from "@/proxy";

/** The proxy's answer, given at once (it waits only to check a Cloudflare Access token). */
function answer(request: NextRequest): Response {
  const result = proxy(request);
  if (result instanceof Promise) throw new Error("the proxy should have answered at once");
  return result;
}

/** The proxy's door (src/proxy.ts, src/lib/surface.ts): pages, prefetches included. */
describe("the proxy", () => {
  afterEach(() => {
    delete process.env.APP_SURFACE;
  });

  const PREFETCHES: Record<string, string>[] = [
    { "next-router-prefetch": "1" },
    { purpose: "prefetch" },
    { rsc: "1", "next-router-prefetch": "1" },
  ];

  it("answers 404 on the shop app for the admin's pages, prefetches included", () => {
    process.env.APP_SURFACE = "store";
    const requests: Record<string, string>[] = [{}, { rsc: "1" }, ...PREFETCHES];
    for (const headers of requests) {
      for (const path of ["/login", "/admin/orders", "/%61dmin"]) {
        expect(
          answer(new NextRequest(`http://localhost:3310${path}`, { headers })).status,
          `${path} ${JSON.stringify(headers)}`,
        ).toBe(404);
      }
    }
  });

  it("answers 404 on the admin app for the shop's pages, prefetches included", () => {
    process.env.APP_SURFACE = "admin";
    const requests: Record<string, string>[] = [{}, ...PREFETCHES];
    for (const headers of requests) {
      expect(answer(new NextRequest("http://localhost:3000/sarees", { headers })).status).toBe(404);
    }
  });

  it("gives every page its CSP, and the sign-in redirect without a session, prefetches included", () => {
    process.env.APP_SURFACE = "admin";
    // A browser's own prefetch is a whole page it may show later: it needs the CSP too.
    const requests: Record<string, string>[] = [{}, { purpose: "prefetch" }];
    for (const headers of requests) {
      const login = answer(new NextRequest("http://localhost:3000/login", { headers }));
      expect(login.headers.get("x-middleware-next")).toBe("1");
      expect(login.headers.get("content-security-policy")).toContain("'nonce-");
      expect(login.headers.get("x-robots-tag")).toBe("noindex, nofollow");

      const signedOut = answer(new NextRequest("http://localhost:3000/admin/orders", { headers }));
      expect(signedOut.status).toBe(307);
      expect(signedOut.headers.get("location")).toContain("/login?callbackUrl=%2Fadmin%2Forders");
    }
  });

  it("opens the dashboard for / on the admin app, and the home page on the shop app", () => {
    process.env.APP_SURFACE = "admin";
    const admin = answer(new NextRequest("http://localhost:3000/"));
    expect(admin.status).toBe(307);
    expect(new URL(admin.headers.get("location")!).pathname).toBe("/admin/dashboard");
    process.env.APP_SURFACE = "store";
    expect(answer(new NextRequest("http://localhost:3310/")).headers.get("x-middleware-next")).toBe("1");
  });

  it("lets only the shop's pages load Razorpay Checkout and the bot check", () => {
    process.env.APP_SURFACE = "all";
    for (const path of ["/", "/sarees", "/checkout", "/account/orders"]) {
      // Signed in (the customer's pages send a signed-out visitor to sign in first).
      const headers = { cookie: "saree-customer.session_token=x.y" };
      const csp = answer(new NextRequest(`http://localhost:3000${path}`, { headers })).headers.get(
        "content-security-policy",
      )!;
      expect(csp, path).toMatch(
        /frame-src 'self' https:\/\/api\.razorpay\.com .*https:\/\/challenges\.cloudflare\.com/,
      );
      expect(csp, path).toMatch(/connect-src 'self' https:\/\/\*\.razorpay\.com/);
    }
    const login = answer(new NextRequest("http://localhost:3000/login")).headers.get("content-security-policy")!;
    expect(login).not.toContain("razorpay");
    expect(login).not.toContain("cloudflare");
    expect(login).toContain("frame-src 'self';");
  });

  it("lets shop pages open payment windows and use the payment sheet for Razorpay, never admin pages", () => {
    process.env.APP_SURFACE = "all";
    const shop = answer(new NextRequest("http://localhost:3000/sarees"));
    expect(shop.headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");
    expect(shop.headers.get("permissions-policy")).toContain('payment=(self "https://api.razorpay.com"');
    const login = answer(new NextRequest("http://localhost:3000/login"));
    expect(login.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(login.headers.get("permissions-policy")).toContain("payment=()");
  });

  it("sends a signed-out visitor of the customer's pages to sign in, and back afterwards", () => {
    process.env.APP_SURFACE = "store";
    for (const path of ["/account", "/account/orders/abc?placed=1", "/checkout"]) {
      const response = answer(new NextRequest(`http://localhost:3310${path}`));
      expect(response.status, path).toBe(307);
      const location = new URL(response.headers.get("location")!);
      expect(location.pathname).toBe("/sign-in");
      expect(location.searchParams.get("next")).toBe(path);
    }
    const signedIn = answer(
      new NextRequest("http://localhost:3310/checkout", { headers: { cookie: "saree-customer.session_token=x.y" } }),
    );
    expect(signedIn.headers.get("x-middleware-next")).toBe("1");
    expect(answer(new NextRequest("http://localhost:3310/accountant")).headers.get("x-middleware-next")).toBe("1");
  });

  it("runs for every page request: the matcher makes no exception for prefetches", () => {
    expect(JSON.stringify(config.matcher)).not.toContain("missing");
    expect(JSON.stringify(config.matcher)).not.toContain("has");
  });
});
