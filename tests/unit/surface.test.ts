import { describe, expect, it } from "vitest";

import { pathOwner, runsWorkers, servesPath, surfaceFrom } from "@/lib/surface";

/** The two doors of one build (src/lib/surface.ts, docs/storefront-plan.md §2). */
describe("the app's doors", () => {
  it("give the admin pages, sign-in, the admin API and Auth.js to the admin app", () => {
    for (const path of [
      "/admin",
      "/admin/orders/123",
      "/login",
      "/login/two-step",
      "/api/v1",
      "/api/v1/orders",
      "/api/auth/session",
    ]) {
      expect(pathOwner(path), path).toBe("admin");
    }
  });

  it("know an admin path however it is spelt", () => {
    for (const path of [
      "/%61dmin",
      "/%2561dmin/orders",
      "/ADMIN",
      "//admin",
      "/%2Fadmin",
      "/%5Cadmin",
      "/api/v%31/orders",
      "/api//v1/orders",
      "/API/AUTH/csrf",
    ]) {
      expect(pathOwner(path), path).toBe("admin");
      expect(servesPath("store", path), path).toBe(false);
    }
  });

  it("give the public and customer APIs, the webhooks and every other page to the shop app", () => {
    for (const path of [
      "/api/public/products",
      "/api/customer/orders",
      "/api/webhooks/razorpay",
      "/api/webhooks/courier/delhivery",
      "/sarees/banarasi-silk",
      "/cart",
      "/administrator",
      "/login-help",
      "/api/v10",
      "/search/100%25-silk",
    ]) {
      expect(pathOwner(path), path).toBe("store");
    }
  });

  it("share the health check, public images, Next.js's files and the home page", () => {
    for (const path of ["/", "/api/health", "/media/products/a.webp", "/_next/static/chunk.js", "/favicon.ico"]) {
      expect(pathOwner(path), path).toBe("both");
    }
  });

  it("let each app answer its own paths only, and one app for both answer all", () => {
    expect(servesPath("store", "/admin/orders")).toBe(false);
    expect(servesPath("store", "/api/v1/orders")).toBe(false);
    expect(servesPath("store", "/api/auth/csrf")).toBe(false);
    expect(servesPath("store", "/api/webhooks/razorpay")).toBe(true);
    expect(servesPath("store", "/sarees")).toBe(true);
    expect(servesPath("admin", "/admin/orders")).toBe(true);
    expect(servesPath("admin", "/api/webhooks/razorpay")).toBe(false);
    expect(servesPath("admin", "/sarees")).toBe(false);
    for (const surface of ["store", "admin"] as const) {
      expect(servesPath(surface, "/api/health"), surface).toBe(true);
      expect(servesPath(surface, "/"), surface).toBe(true);
    }
    for (const path of ["/admin", "/api/v1/orders", "/api/webhooks/razorpay", "/sarees"]) {
      expect(servesPath("all", path), path).toBe(true);
    }
  });

  it("read APP_SURFACE, and run the background work on the admin app only", () => {
    expect(surfaceFrom("store")).toBe("store");
    expect(surfaceFrom("admin")).toBe("admin");
    expect(surfaceFrom("all")).toBe("all");
    expect(surfaceFrom(undefined)).toBe("all");
    expect(surfaceFrom("Store")).toBe("all");
    expect(runsWorkers("all")).toBe(true);
    expect(runsWorkers("admin")).toBe(true);
    expect(runsWorkers("store")).toBe(false);
  });
});
