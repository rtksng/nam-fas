import { describe, expect, it } from "vitest";

import {
  averageOrderValue,
  DASHBOARD_MAX_RANGE_DAYS,
  type OrderStatusAggregate,
  resolveDashboardPeriod,
  rollUpOrders,
  toPostgresTimeZone,
} from "@/modules/dashboard/dashboard.rules";

const KOLKATA = "Asia/Kolkata";
/** 25 Nov 2026, 20:00 UTC = 26 Nov 2026, 01:30 in Asia/Kolkata. */
const NOW = new Date("2026-11-25T20:00:00Z");

describe("resolveDashboardPeriod", () => {
  it("defaults to the last 30 business-local days ending today", () => {
    expect(resolveDashboardPeriod({}, KOLKATA, NOW)).toEqual({
      ok: true,
      period: { from: "2026-10-28", to: "2026-11-26", days: 30 },
    });
    // The same instant is still 25 Nov in UTC.
    expect(resolveDashboardPeriod({}, "UTC", NOW)).toEqual({
      ok: true,
      period: { from: "2026-10-27", to: "2026-11-25", days: 30 },
    });
  });

  it("fills in a missing end (today) or start (30 days ending on the end date)", () => {
    expect(resolveDashboardPeriod({ from: "2026-11-01" }, KOLKATA, NOW)).toEqual({
      ok: true,
      period: { from: "2026-11-01", to: "2026-11-26", days: 26 },
    });
    expect(resolveDashboardPeriod({ to: "2026-03-31" }, KOLKATA, NOW)).toEqual({
      ok: true,
      period: { from: "2026-03-02", to: "2026-03-31", days: 30 },
    });
  });

  it("keeps explicit periods, including a single day and future dates", () => {
    expect(resolveDashboardPeriod({ from: "2026-11-01", to: "2026-11-30" }, KOLKATA, NOW)).toEqual({
      ok: true,
      period: { from: "2026-11-01", to: "2026-11-30", days: 30 },
    });
    expect(resolveDashboardPeriod({ from: "2026-11-26", to: "2026-11-26" }, KOLKATA, NOW)).toEqual({
      ok: true,
      period: { from: "2026-11-26", to: "2026-11-26", days: 1 },
    });
    expect(resolveDashboardPeriod({ from: "2027-01-01", to: "2027-01-31" }, KOLKATA, NOW)).toMatchObject({ ok: true });
  });

  it("accepts up to 366 days (a leap year) and rejects longer periods", () => {
    expect(DASHBOARD_MAX_RANGE_DAYS).toBe(366);
    expect(resolveDashboardPeriod({ from: "2028-01-01", to: "2028-12-31" }, KOLKATA, NOW)).toEqual({
      ok: true,
      period: { from: "2028-01-01", to: "2028-12-31", days: 366 },
    });
    expect(resolveDashboardPeriod({ from: "2025-11-26", to: "2026-11-26" }, KOLKATA, NOW)).toMatchObject({
      ok: true,
      period: { days: 366 },
    });
    expect(resolveDashboardPeriod({ from: "2025-11-25", to: "2026-11-26" }, KOLKATA, NOW)).toEqual({
      ok: false,
      issue: { path: "from", message: "The date range can cover at most 366 days (367 days selected)." },
    });
    // A start date alone is measured up to today.
    expect(resolveDashboardPeriod({ from: "2025-01-01" }, KOLKATA, NOW)).toEqual({
      ok: false,
      issue: { path: "from", message: "The date range can cover at most 366 days (695 days selected)." },
    });
  });

  it("rejects a start after the end", () => {
    expect(resolveDashboardPeriod({ from: "2026-11-30", to: "2026-11-01" }, KOLKATA, NOW)).toEqual({
      ok: false,
      issue: { path: "to", message: "The end date must be on or after the start date." },
    });
    expect(resolveDashboardPeriod({ from: "2026-11-27" }, KOLKATA, NOW)).toEqual({
      ok: false,
      issue: { path: "from", message: "The start date cannot be after today (2026-11-26)." },
    });
  });

  it("rejects dates that are not real YYYY-MM-DD calendar dates", () => {
    expect(resolveDashboardPeriod({ from: "2026-02-30" }, KOLKATA, NOW)).toEqual({
      ok: false,
      issue: { path: "from", message: "Use the format YYYY-MM-DD." },
    });
    expect(resolveDashboardPeriod({ to: "26-11-2026" }, KOLKATA, NOW)).toEqual({
      ok: false,
      issue: { path: "to", message: "Use the format YYYY-MM-DD." },
    });
    expect(resolveDashboardPeriod({ from: "" }, KOLKATA, NOW)).toMatchObject({ ok: false, issue: { path: "from" } });
  });
});

describe("toPostgresTimeZone", () => {
  it("canonicalizes names so PostgreSQL never reads them as abbreviations", () => {
    const kolkata = toPostgresTimeZone("Asia/Kolkata");
    expect(kolkata).toMatch(/^Asia\/(Kolkata|Calcutta)$/);
    // PostgreSQL would read "IST" as Israel Standard Time (UTC+02:00); Intl means India.
    expect(toPostgresTimeZone("IST")).toBe(kolkata);
    expect(toPostgresTimeZone("asia/kolkata")).toBe(kolkata);
    expect(toPostgresTimeZone("America/New_York")).toBe("America/New_York");
    expect(toPostgresTimeZone("UTC")).toBe("UTC");
  });

  it("rewrites fixed offsets in POSIX form (PostgreSQL treats positive offsets as west of UTC)", () => {
    expect(toPostgresTimeZone("+05:30")).toBe("-05:30");
    expect(toPostgresTimeZone("-03:00")).toBe("+03:00");
    expect(toPostgresTimeZone("+0530")).toBe("-05:30");
  });

  it("throws for unknown time zones", () => {
    expect(() => toPostgresTimeZone("Mars/Olympus_Mons")).toThrow(RangeError);
  });
});

describe("averageOrderValue", () => {
  it("divides with half-up rounding and returns 0 without orders", () => {
    expect(averageOrderValue(0, 0)).toBe(0);
    expect(averageOrderValue(1_970_750, 7)).toBe(281_536); // 281,535.71
    expect(averageOrderValue(10, 4)).toBe(3); // 2.5
    expect(averageOrderValue(9, 4)).toBe(2); // 2.25
  });
});

describe("rollUpOrders", () => {
  const aggregate = (
    status: OrderStatusAggregate["status"],
    count: number,
    grandTotal: number,
    grossProfit: number,
  ) => ({
    status,
    count,
    grandTotal,
    grossProfit,
  });

  it("returns zero counts for every status, in lifecycle order, when nothing was placed", () => {
    expect(rollUpOrders([])).toEqual({
      orders: { total: 0, pending: 0, confirmed: 0, packed: 0, shipped: 0, delivered: 0, cancelled: 0, returned: 0 },
      statusBreakdown: [
        { status: "PENDING", count: 0 },
        { status: "CONFIRMED", count: 0 },
        { status: "PACKED", count: 0 },
        { status: "SHIPPED", count: 0 },
        { status: "DELIVERED", count: 0 },
        { status: "CANCELLED", count: 0 },
        { status: "RETURNED", count: 0 },
      ],
      totalSales: 0,
      orderCountForSales: 0,
      averageOrderValue: 0,
      grossProfit: 0,
    });
  });

  it("counts every status but takes sales and gross profit from confirmed, packed, shipped and delivered orders only", () => {
    const rollup = rollUpOrders([
      aggregate("DELIVERED", 3, 300_000, 90_000),
      aggregate("PENDING", 2, 50_000, 10_000),
      aggregate("CONFIRMED", 1, 100_000, 30_000),
      aggregate("CANCELLED", 1, 70_000, 20_000),
      aggregate("RETURNED", 1, 80_000, 25_000),
      aggregate("SHIPPED", 1, 60_000, -5_000),
    ]);
    expect(rollup.orders).toEqual({
      total: 9,
      pending: 2,
      confirmed: 1,
      packed: 0,
      shipped: 1,
      delivered: 3,
      cancelled: 1,
      returned: 1,
    });
    expect(rollup.statusBreakdown.map((entry) => entry.count)).toEqual([2, 1, 0, 1, 3, 1, 1]);
    expect(rollup.totalSales).toBe(300_000 + 100_000 + 60_000);
    expect(rollup.orderCountForSales).toBe(5);
    expect(rollup.averageOrderValue).toBe(92_000);
    expect(rollup.grossProfit).toBe(90_000 + 30_000 - 5_000);
  });

  it("merges repeated aggregates of the same status", () => {
    const rollup = rollUpOrders([aggregate("PACKED", 1, 10_000, 4_000), aggregate("PACKED", 2, 30_000, 6_000)]);
    expect(rollup.orders.packed).toBe(3);
    expect(rollup.totalSales).toBe(40_000);
    expect(rollup.grossProfit).toBe(10_000);
  });
});
