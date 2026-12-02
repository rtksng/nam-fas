import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  apiGet,
  apiGetPage,
  apiSend,
  apiUpload,
  apiUrl,
  applyApiFieldErrors,
  fieldErrorsFromApiError,
  getErrorMessage,
  isApiError,
  resetLoginRedirectForTests,
  toSearchParams,
} from "@/lib/http/client";
import { makeQueryClient, shouldRetryQuery } from "@/lib/http/query-client";

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
}

const fetchMock = vi.fn<typeof fetch>();

function lastCall(): { url: string; init: RequestInit } {
  const call = fetchMock.mock.calls.at(-1);
  if (!call) throw new Error("fetch was not called");
  return { url: String(call[0]), init: call[1] ?? {} };
}

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error("expected the request to fail");
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  resetLoginRedirectForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("URL building", () => {
  it("prefixes /api/v1 and leaves /api/* paths alone", () => {
    expect(apiUrl("/products")).toBe("/api/v1/products");
    expect(apiUrl("orders/abc")).toBe("/api/v1/orders/abc");
    expect(apiUrl("/api/health")).toBe("/api/health");
    expect(apiUrl("/api/v1/settings")).toBe("/api/v1/settings");
  });

  it("serialises query values and skips empty ones", () => {
    expect(apiUrl("/orders", { page: 2, pageSize: 20, search: "", status: undefined, from: null, cod: false })).toBe(
      "/api/v1/orders?page=2&pageSize=20&cod=false",
    );
    expect(toSearchParams({ tag: ["silk", "", "cotton"] }).toString()).toBe("tag=silk&tag=cotton");
    expect(apiUrl("/invoices/1/pdf?download=1", { a: 1 })).toBe("/api/v1/invoices/1/pdf?download=1&a=1");
  });
});

describe("successful requests", () => {
  it("apiGet unwraps { data } and sends a same-origin, uncached JSON request", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { id: "1", name: "Silk" } }));
    await expect(apiGet<{ id: string }>("/categories/1", { include: "x" })).resolves.toEqual({ id: "1", name: "Silk" });
    const { url, init } = lastCall();
    expect(url).toBe("/api/v1/categories/1?include=x");
    expect(init.method).toBe("GET");
    expect(init.credentials).toBe("same-origin");
    expect(init.cache).toBe("no-store");
    expect(new Headers(init.headers).get("accept")).toBe("application/json");
    expect(init.body).toBeUndefined();
  });

  it("apiGetPage returns rows and pagination meta", async () => {
    const meta = { page: 2, pageSize: 20, total: 41, totalPages: 3 };
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ id: "a" }], meta }));
    await expect(apiGetPage("/products", { page: 2 })).resolves.toEqual({ data: [{ id: "a" }], meta });
  });

  it("apiGetPage rejects a payload without data[] and meta", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { id: "a" } }));
    const error = await rejection(apiGetPage("/products"));
    expect(error.code).toBe("INVALID_RESPONSE");
  });

  it("apiSend posts JSON with the Idempotency-Key header", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { id: "o1" } }, { status: 201 }));
    const result = await apiSend<{ id: string }>("POST", "/orders", { items: [] }, { idempotencyKey: "key-12345678" });
    expect(result).toEqual({ id: "o1" });
    const { url, init } = lastCall();
    const headers = new Headers(init.headers);
    expect(url).toBe("/api/v1/orders");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ items: [] }));
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("idempotency-key")).toBe("key-12345678");
  });

  it("apiSend without a body sends no content type, and 204 resolves to undefined", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(apiSend("POST", "/categories/1/archive")).resolves.toBeUndefined();
    const { init } = lastCall();
    expect(init.body).toBeUndefined();
    expect(new Headers(init.headers).has("content-type")).toBe(false);
    expect(new Headers(init.headers).has("idempotency-key")).toBe(false);
  });

  it("apiUpload sends the FormData untouched (browser sets the multipart boundary)", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { key: "products/a.webp" } }, { status: 201 }));
    const form = new FormData();
    form.set("purpose", "product");
    await expect(apiUpload("/uploads", form)).resolves.toEqual({ key: "products/a.webp" });
    const { init } = lastCall();
    expect(init.method).toBe("POST");
    expect(init.body).toBe(form);
    expect(new Headers(init.headers).has("content-type")).toBe(false);
  });

  it("forwards the abort signal", async () => {
    const controller = new AbortController();
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: 1 }));
    await apiGet("/x", undefined, { signal: controller.signal });
    expect(lastCall().init.signal).toBe(controller.signal);
  });
});

describe("failures", () => {
  it("maps the error envelope to ApiError", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          error: {
            code: "INSUFFICIENT_STOCK",
            message: "Not enough stock for Banarasi silk: requested 3, available 1.",
            details: { shortages: [{ variantId: "v1", requested: 3, available: 1 }] },
            requestId: "req-123456789",
          },
        },
        { status: 409 },
      ),
    );
    const error = await rejection(apiSend("POST", "/orders/1/status", { status: "CONFIRMED" }));
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(409);
    expect(error.code).toBe("INSUFFICIENT_STOCK");
    expect(error.message).toContain("Not enough stock");
    expect(error.details).toEqual({ shortages: [{ variantId: "v1", requested: 3, available: 1 }] });
    expect(error.requestId).toBe("req-123456789");
    expect(isApiError(error, "INSUFFICIENT_STOCK")).toBe(true);
    expect(isApiError(error, "CONFLICT")).toBe(false);
  });

  it("uses friendly fallbacks for responses without the envelope", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("<html>Bad gateway</html>", { status: 502, headers: { "content-type": "text/html" } }),
    );
    const gateway = await rejection(apiGet("/dashboard"));
    expect(gateway.status).toBe(502);
    expect(gateway.code).toBe("PROVIDER_UNAVAILABLE");
    expect(gateway.message).not.toContain("html");

    fetchMock.mockResolvedValueOnce(new Response("oops", { status: 500 }));
    expect((await rejection(apiGet("/dashboard"))).code).toBe("INTERNAL_ERROR");

    fetchMock.mockResolvedValueOnce(
      new Response("{not json", { status: 429, headers: { "content-type": "application/json" } }),
    );
    expect((await rejection(apiGet("/dashboard"))).code).toBe("RATE_LIMITED");
  });

  it("rejects a 200 response that is not JSON", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    expect((await rejection(apiGet("/settings"))).code).toBe("INVALID_RESPONSE");
  });

  it("turns network failures into NETWORK_ERROR with status 0", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const error = await rejection(apiGet("/products"));
    expect(error.status).toBe(0);
    expect(error.code).toBe("NETWORK_ERROR");
    expect(error.message).toMatch(/internet connection/);
  });

  it("rethrows aborts untouched so TanStack Query can treat them as cancellations", async () => {
    const abort = new DOMException("The operation was aborted.", "AbortError");
    fetchMock.mockRejectedValueOnce(abort);
    await expect(apiGet("/products")).rejects.toBe(abort);
  });
});

describe("401 handling", () => {
  function stubWindow(pathname: string, search = "") {
    const assign = vi.fn();
    vi.stubGlobal("window", { location: { pathname, search, assign } });
    return assign;
  }
  const unauthenticated = () =>
    jsonResponse(
      { error: { code: "UNAUTHENTICATED", message: "Please sign in to continue.", requestId: "r-12345678" } },
      { status: 401 },
    );

  it("sends the browser to the login page with a callback to the current admin page (once)", async () => {
    const assign = stubWindow("/admin/orders", "?status=PENDING");
    fetchMock.mockResolvedValueOnce(unauthenticated()).mockResolvedValueOnce(unauthenticated());
    const error = await rejection(apiGet("/orders"));
    expect(error.code).toBe("UNAUTHENTICATED");
    await rejection(apiGet("/orders"));
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(
      `/login?callbackUrl=${encodeURIComponent("/admin/orders?status=PENDING")}&reason=expired`,
    );
  });

  it("does not loop on the login page", async () => {
    const assign = stubWindow("/login");
    fetchMock.mockResolvedValueOnce(unauthenticated());
    await rejection(apiGet("/auth/session"));
    expect(assign).not.toHaveBeenCalled();
  });

  it("omits the callback for non-admin pages", async () => {
    const assign = stubWindow("/somewhere");
    fetchMock.mockResolvedValueOnce(unauthenticated());
    await rejection(apiGet("/auth/session"));
    expect(assign).toHaveBeenCalledWith("/login?reason=expired");
  });
});

describe("error helpers", () => {
  const validation = new ApiError({
    status: 400,
    code: "VALIDATION_ERROR",
    message: "Invalid request body.",
    details: {
      issues: [
        { path: "shippingAddress.pincode", message: "Enter a valid 6-digit PIN code." },
        { path: "items.0.quantity", message: "Quantity must be at least 1." },
        { path: "", message: "Add at least one item." },
        { nonsense: true },
      ],
    },
  });

  it("getErrorMessage shows API and deliberate messages but hides programming errors", () => {
    expect(getErrorMessage(validation)).toBe("Invalid request body.");
    expect(getErrorMessage(new Error("Add at least one item first."))).toBe("Add at least one item first.");
    expect(getErrorMessage(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(
      "Something went wrong. Please try again.",
    );
    expect(getErrorMessage("Plain text")).toBe("Plain text");
    expect(getErrorMessage(undefined, "Could not save.")).toBe("Could not save.");
  });

  it("fieldErrorsFromApiError reads details.issues", () => {
    expect(fieldErrorsFromApiError(validation)).toEqual([
      { path: "shippingAddress.pincode", message: "Enter a valid 6-digit PIN code." },
      { path: "items.0.quantity", message: "Quantity must be at least 1." },
      { path: "", message: "Add at least one item." },
    ]);
    expect(fieldErrorsFromApiError(new Error("x"))).toEqual([]);
    expect(
      fieldErrorsFromApiError(new ApiError({ status: 409, code: "CONFLICT", message: "x", details: { matches: [] } })),
    ).toEqual([]);
  });

  it("applyApiFieldErrors sets field errors, focuses the first and collects form-level messages", () => {
    const setError = vi.fn();
    expect(applyApiFieldErrors({ setError }, validation)).toBe(true);
    expect(setError).toHaveBeenNthCalledWith(
      1,
      "shippingAddress.pincode",
      { type: "server", message: "Enter a valid 6-digit PIN code." },
      { shouldFocus: true },
    );
    expect(setError).toHaveBeenNthCalledWith(
      2,
      "items.0.quantity",
      { type: "server", message: "Quantity must be at least 1." },
      { shouldFocus: false },
    );
    expect(setError).toHaveBeenNthCalledWith(3, "root.server", { type: "server", message: "Add at least one item." });
  });

  it("applyApiFieldErrors maps paths and sends unknown fields to the form-level message", () => {
    const setError = vi.fn();
    applyApiFieldErrors({ setError }, validation, {
      mapPath: (path) => (path.startsWith("shippingAddress.") ? path.replace("shippingAddress", "address") : null),
      focus: false,
    });
    expect(setError).toHaveBeenCalledWith(
      "address.pincode",
      { type: "server", message: "Enter a valid 6-digit PIN code." },
      { shouldFocus: false },
    );
    expect(setError).toHaveBeenCalledWith("root.server", {
      type: "server",
      message: "Quantity must be at least 1. Add at least one item.",
    });
  });

  it("applyApiFieldErrors returns false when there is nothing to apply", () => {
    const setError = vi.fn();
    expect(applyApiFieldErrors({ setError }, new ApiError({ status: 500, code: "INTERNAL_ERROR", message: "x" }))).toBe(
      false,
    );
    expect(setError).not.toHaveBeenCalled();
  });
});

describe("query client defaults", () => {
  it("never retries 4xx responses and retries other failures once", () => {
    const notFound = new ApiError({ status: 404, code: "NOT_FOUND", message: "x" });
    const network = new ApiError({ status: 0, code: "NETWORK_ERROR", message: "x" });
    const server = new ApiError({ status: 503, code: "PROVIDER_UNAVAILABLE", message: "x" });
    expect(shouldRetryQuery(0, notFound)).toBe(false);
    expect(shouldRetryQuery(0, network)).toBe(true);
    expect(shouldRetryQuery(1, network)).toBe(false);
    expect(shouldRetryQuery(0, server)).toBe(true);
    expect(shouldRetryQuery(0, new Error("boom"))).toBe(true);
  });

  it("uses a 30 s stale time and no refetch on window focus", () => {
    const defaults = makeQueryClient().getDefaultOptions();
    expect(defaults.queries?.staleTime).toBe(30_000);
    expect(defaults.queries?.refetchOnWindowFocus).toBe(false);
    expect(defaults.mutations?.retry).toBe(false);
  });
});
