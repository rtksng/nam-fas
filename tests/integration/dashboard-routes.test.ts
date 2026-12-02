import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET as getDashboardRoute } from "@/app/api/v1/dashboard/route";
import { getCurrentAdmin } from "@/lib/auth/current-admin";
import type { DashboardData } from "@/modules/dashboard/dashboard.types";

import { adminContext } from "../helpers/context";
import { setBusinessSettings } from "../helpers/dashboard-fixtures";
import { ensureSettings, makeOrder, makeProduct } from "../helpers/factories";

vi.mock("@/lib/auth/current-admin", () => ({
  getCurrentAdmin: vi.fn(),
  requireAdminPage: vi.fn(),
}));

const BASE = "http://localhost:3000";
const noParams = { params: Promise.resolve({}) };

interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: { issues?: { path: string; message: string }[] };
    requestId: string;
  };
}

function get(path: string) {
  return getDashboardRoute(new NextRequest(new URL(path, BASE), { method: "GET" }), noParams);
}

beforeEach(async () => {
  await ensureSettings();
  await setBusinessSettings({ timeZone: "Asia/Kolkata" });
  const ctx = await adminContext();
  vi.mocked(getCurrentAdmin).mockResolvedValue({ id: ctx.adminId!, name: "Shop Owner", email: "owner@example.com" });
});

describe("GET /api/v1/dashboard", () => {
  it("requires an authenticated admin", async () => {
    vi.mocked(getCurrentAdmin).mockResolvedValue(null);
    const response = await get("/api/v1/dashboard");
    expect(response.status).toBe(401);
    expect(((await response.json()) as ApiErrorBody).error.code).toBe("UNAUTHENTICATED");
  });

  it("returns the dashboard for the requested period in the standard envelope", async () => {
    const { variant } = await makeProduct({ sellingPrice: 150_000, stock: 5 });
    const order = await makeOrder({
      lines: [{ variantId: variant.id, quantity: 2 }],
      placedAt: new Date("2026-11-25T20:00:00Z"),
      status: "CONFIRMED",
    });

    const response = await get("/api/v1/dashboard?from=2026-11-20&to=2026-11-26");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as { data: DashboardData };
    expect(Object.keys(body)).toEqual(["data"]);
    expect(body.data.range).toEqual({ from: "2026-11-20", to: "2026-11-26", timeZone: "Asia/Kolkata" });
    expect(body.data.finance).toMatchObject({ totalSales: 300_000, orderCountForSales: 1, pendingPayments: 300_000 });
    expect(body.data.salesSeries).toHaveLength(7);
    expect(body.data.salesSeries.at(-1)).toEqual({ date: "2026-11-26", orders: 1, sales: 300_000 });
    expect(body.data.recentOrders).toEqual([
      expect.objectContaining({ id: order.id, status: "CONFIRMED", placedAt: "2026-11-25T20:00:00.000Z" }),
    ]);
    expect(body.data.inventory).toMatchObject({ totalUnits: 5, reservedUnits: 2, availableUnits: 3 });
  });

  it("defaults to the last 30 days when no period is given", async () => {
    const response = await get("/api/v1/dashboard");
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as { data: DashboardData };
    expect(data.salesSeries).toHaveLength(30);
    expect(data.salesSeries[0]?.date).toBe(data.range.from);
    expect(data.salesSeries.at(-1)?.date).toBe(data.range.to);
  });

  it("rejects invalid periods with a validation error", async () => {
    const reversed = await get("/api/v1/dashboard?from=2026-11-30&to=2026-11-01");
    expect(reversed.status).toBe(400);
    const reversedError = ((await reversed.json()) as ApiErrorBody).error;
    expect(reversedError.code).toBe("VALIDATION_ERROR");
    expect(reversedError.details?.issues).toEqual([
      { path: "to", message: "The end date must be on or after the start date." },
    ]);

    const malformed = await get("/api/v1/dashboard?from=2026-13-01");
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as ApiErrorBody).error.details?.issues).toEqual([
      { path: "from", message: "Use the format YYYY-MM-DD." },
    ]);

    const tooLong = await get("/api/v1/dashboard?from=2025-01-01&to=2026-11-26");
    expect(tooLong.status).toBe(400);
    const tooLongError = ((await tooLong.json()) as ApiErrorBody).error;
    expect(tooLongError).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "The date range can cover at most 366 days (695 days selected).",
      details: {
        issues: [{ path: "from", message: "The date range can cover at most 366 days (695 days selected)." }],
      },
    });
  });
});
