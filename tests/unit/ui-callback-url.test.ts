import { describe, expect, it } from "vitest";

import { buildLoginUrl, resolveCallbackUrl, sanitizeCallbackUrl } from "@/lib/http/callback-url";

describe("sanitizeCallbackUrl", () => {
  it("accepts admin paths with query and hash", () => {
    expect(sanitizeCallbackUrl("/admin")).toBe("/admin");
    expect(sanitizeCallbackUrl("/admin/orders")).toBe("/admin/orders");
    expect(sanitizeCallbackUrl("/admin/orders?status=PENDING&page=2")).toBe("/admin/orders?status=PENDING&page=2");
    expect(sanitizeCallbackUrl("/admin/settings#security")).toBe("/admin/settings#security");
    expect(sanitizeCallbackUrl("  /admin/products  ")).toBe("/admin/products");
  });

  it("rejects other origins, schemes and protocol-relative URLs", () => {
    for (const value of [
      "//evil.example/admin",
      "///evil.example",
      "https://evil.example/admin",
      "http://localhost:3000/admin",
      "javascript:alert(1)",
      "data:text/html,hi",
      "admin/orders",
      "",
      "   ",
    ]) {
      expect(sanitizeCallbackUrl(value), value).toBeNull();
    }
  });

  it("rejects backslash and control-character tricks that browsers normalise into another host", () => {
    for (const value of [
      "/\\evil.example",
      "/admin\\..\\..\\evil",
      "/\t/evil.example",
      "/admin\n/orders",
      "/\u0000admin",
    ]) {
      expect(sanitizeCallbackUrl(value), JSON.stringify(value)).toBeNull();
    }
  });

  it("rejects paths outside /admin, including after dot-segment normalisation", () => {
    for (const value of [
      "/login",
      "/",
      "/api/v1/orders",
      "/administrator",
      "/admin-evil",
      "/admin/../api/v1/settings",
      "/admin/%2e%2e/login",
      "/admin/./../media/x",
    ]) {
      expect(sanitizeCallbackUrl(value), value).toBeNull();
    }
  });

  it("rejects non-strings and overly long values", () => {
    expect(sanitizeCallbackUrl(undefined)).toBeNull();
    expect(sanitizeCallbackUrl(null)).toBeNull();
    expect(sanitizeCallbackUrl(["/admin"])).toBeNull();
    expect(sanitizeCallbackUrl(`/admin/${"a".repeat(3000)}`)).toBeNull();
  });
});

describe("resolveCallbackUrl / buildLoginUrl", () => {
  it("falls back to the dashboard", () => {
    expect(resolveCallbackUrl("//evil.example")).toBe("/admin/dashboard");
    expect(resolveCallbackUrl(undefined)).toBe("/admin/dashboard");
    expect(resolveCallbackUrl("/admin/customers")).toBe("/admin/customers");
  });

  it("builds login URLs with a safe callback only", () => {
    expect(buildLoginUrl("/admin/orders?page=2")).toBe(
      `/login?callbackUrl=${encodeURIComponent("/admin/orders?page=2")}`,
    );
    expect(buildLoginUrl("https://evil.example")).toBe("/login");
    expect(buildLoginUrl(null, { reason: "expired" })).toBe("/login?reason=expired");
  });
});
