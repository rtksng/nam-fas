import { describe, expect, it } from "vitest";

import {
  adjustStockHref,
  businessToday,
  COD_SETTLEMENTS_HREF,
  dashboardRangeSearchParams,
  DEFAULT_DASHBOARD_PRESET,
  formatDay,
  formatDayLong,
  formatDayShort,
  formatRangeLabel,
  inventoryHref,
  lowestStockFirstHref,
  matchingPreset,
  orderHref,
  ordersInRangeHref,
  parseDashboardRange,
  presetRange,
  rangeDayCount,
  selectionRange,
  selectionTitle,
  validateCustomRange,
} from "@/app/(admin)/admin/dashboard/_components/dashboard-range";
import { DASHBOARD_MAX_RANGE_DAYS } from "@/modules/dashboard/dashboard.rules";

describe("dashboard quick ranges", () => {
  it("uses the business-local date, not the UTC date", () => {
    // 20:00 UTC on 30 Nov is already 1 Dec 01:30 in India, but still 30 Nov 12:00 in California.
    const now = new Date("2026-11-30T20:00:00Z");
    expect(businessToday(now, "Asia/Kolkata")).toBe("2026-12-01");
    expect(businessToday(now, "America/Los_Angeles")).toBe("2026-11-30");
    expect(businessToday(now, "UTC")).toBe("2026-11-30");

    const india = businessToday(now, "Asia/Kolkata");
    expect(presetRange("this-month", india)).toEqual({ from: "2026-12-01", to: "2026-12-01" });
    expect(presetRange("last-month", india)).toEqual({ from: "2026-11-01", to: "2026-11-30" });

    const california = businessToday(now, "America/Los_Angeles");
    expect(presetRange("this-month", california)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(presetRange("last-month", california)).toEqual({ from: "2026-10-01", to: "2026-10-31" });
  });

  it("computes every preset relative to today", () => {
    const today = "2026-11-26";
    expect(presetRange("today", today)).toEqual({ from: "2026-11-26", to: "2026-11-26" });
    expect(presetRange("7d", today)).toEqual({ from: "2026-11-20", to: "2026-11-26" });
    expect(presetRange("30d", today)).toEqual({ from: "2026-10-28", to: "2026-11-26" });
    expect(presetRange("this-month", today)).toEqual({ from: "2026-11-01", to: "2026-11-26" });
    expect(presetRange("last-month", today)).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    expect(rangeDayCount(presetRange("7d", today))).toBe(7);
    expect(rangeDayCount(presetRange("30d", today))).toBe(30);
  });

  it("handles month and year boundaries, including leap years", () => {
    expect(presetRange("last-month", "2027-01-15")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(presetRange("last-month", "2028-03-01")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(presetRange("this-month", "2027-01-01")).toEqual({ from: "2027-01-01", to: "2027-01-01" });
    expect(presetRange("7d", "2027-01-03")).toEqual({ from: "2026-12-28", to: "2027-01-03" });
  });

  it("names a custom range that matches a quick range", () => {
    const today = "2026-11-26";
    expect(matchingPreset({ from: "2026-11-20", to: "2026-11-26" }, today)).toBe("7d");
    expect(matchingPreset({ from: "2026-11-19", to: "2026-11-26" }, today)).toBeNull();
    expect(selectionTitle({ kind: "custom", from: "2026-10-01", to: "2026-10-31" }, today)).toBe("Last month");
    expect(selectionTitle({ kind: "custom", from: "2026-10-02", to: "2026-10-31" }, today)).toBe("Custom range");
    expect(selectionTitle({ kind: "preset", preset: "today" }, today)).toBe("Today");
  });
});

describe("dashboard range in the URL", () => {
  const today = "2026-11-26";
  const parse = (query: string) => parseDashboardRange(new URLSearchParams(query), today);

  it("defaults to the last 30 days", () => {
    expect(parse("")).toEqual({ kind: "preset", preset: DEFAULT_DASHBOARD_PRESET });
    expect(parse("range=nonsense")).toEqual({ kind: "preset", preset: "30d" });
    expect(selectionRange(parse(""), today)).toEqual({ from: "2026-10-28", to: "2026-11-26" });
  });

  it("reads quick ranges and custom dates (custom dates win)", () => {
    expect(parse("range=7d")).toEqual({ kind: "preset", preset: "7d" });
    expect(parse("range=last-month")).toEqual({ kind: "preset", preset: "last-month" });
    expect(parse("range=7d&from=2026-01-01&to=2026-01-31")).toEqual({
      kind: "custom",
      from: "2026-01-01",
      to: "2026-01-31",
    });
  });

  it("resolves a missing end like the API (to = today, from = to − 29 days)", () => {
    expect(parse("from=2026-11-01")).toEqual({ kind: "custom", from: "2026-11-01", to: "2026-11-26" });
    expect(parse("to=2026-10-31")).toEqual({ kind: "custom", from: "2026-10-02", to: "2026-10-31" });
  });

  it("keeps invalid dates so the API can explain the problem", () => {
    expect(parse("from=2026-13-40&to=2026-11-26")).toEqual({ kind: "custom", from: "2026-13-40", to: "2026-11-26" });
    expect(parse("to=garbage")).toEqual({ kind: "custom", from: "garbage", to: "garbage" });
  });

  it("writes a clean URL for the default range and keeps unrelated params", () => {
    const current = new URLSearchParams("range=7d&from=2026-01-01&to=2026-01-02&tab=x");
    expect(dashboardRangeSearchParams(current, { kind: "preset", preset: "30d" }).toString()).toBe("tab=x");
    expect(dashboardRangeSearchParams(current, { kind: "preset", preset: "today" }).toString()).toBe(
      "tab=x&range=today",
    );
    expect(
      dashboardRangeSearchParams(current, { kind: "custom", from: "2026-02-01", to: "2026-02-28" }).toString(),
    ).toBe("tab=x&from=2026-02-01&to=2026-02-28");
  });

  it("round-trips selections through the URL", () => {
    for (const selection of [
      { kind: "preset", preset: "this-month" },
      { kind: "preset", preset: "30d" },
      { kind: "custom", from: "2025-12-01", to: "2026-02-15" },
    ] as const) {
      expect(parseDashboardRange(dashboardRangeSearchParams(new URLSearchParams(), selection), today)).toEqual(
        selection,
      );
    }
  });
});

describe("custom range validation (same rules and messages as GET /dashboard)", () => {
  it("accepts a valid range up to the maximum length", () => {
    expect(validateCustomRange({ from: " 2026-01-01 ", to: "2026-01-31" })).toEqual({
      ok: true,
      range: { from: "2026-01-01", to: "2026-01-31" },
    });
    // 2028 is a leap year: 1 Jan – 31 Dec is exactly 366 days.
    expect(validateCustomRange({ from: "2028-01-01", to: "2028-12-31" }).ok).toBe(true);
    expect(DASHBOARD_MAX_RANGE_DAYS).toBe(366);
  });

  it("requires both dates", () => {
    expect(validateCustomRange({ from: "", to: "2026-01-31" })).toEqual({
      ok: false,
      issue: { path: "from", message: "Choose a start date." },
    });
    expect(validateCustomRange({ from: "2026-01-01", to: " " })).toEqual({
      ok: false,
      issue: { path: "to", message: "Choose an end date." },
    });
  });

  it("rejects reversed and too-long ranges with the API's messages", () => {
    expect(validateCustomRange({ from: "2026-02-01", to: "2026-01-31" })).toEqual({
      ok: false,
      issue: { path: "to", message: "The end date must be on or after the start date." },
    });
    expect(validateCustomRange({ from: "2025-01-01", to: "2026-01-31" })).toEqual({
      ok: false,
      issue: { path: "from", message: "The date range can cover at most 366 days (396 days selected)." },
    });
    expect(validateCustomRange({ from: "2026-02-30", to: "2026-03-01" })).toEqual({
      ok: false,
      issue: { path: "from", message: "Use the format YYYY-MM-DD." },
    });
  });
});

describe("dashboard labels", () => {
  it("formats business-local dates without shifting the day", () => {
    expect(formatDayShort("2026-11-26")).toBe("26 Nov");
    expect(formatDay("2026-01-05")).toBe("5 Jan 2026");
    expect(formatDayLong("2026-11-26")).toBe("Thu, 26 Nov 2026");
    expect(formatDayShort("not-a-date")).toBe("not-a-date");
  });

  it("formats ranges compactly", () => {
    expect(formatRangeLabel({ from: "2026-10-28", to: "2026-11-26" })).toBe("28 Oct – 26 Nov 2026");
    expect(formatRangeLabel({ from: "2025-12-15", to: "2026-01-14" })).toBe("15 Dec 2025 – 14 Jan 2026");
    expect(formatRangeLabel({ from: "2026-11-26", to: "2026-11-26" })).toBe("26 Nov 2026");
    expect(formatRangeLabel({ from: "bad", to: "2026-11-26" })).toBe("bad – 2026-11-26");
    expect(rangeDayCount({ from: "bad", to: "2026-11-26" })).toBe(0);
  });
});

describe("dashboard links", () => {
  const range = { from: "2026-10-28", to: "2026-11-26" };

  it("passes the period and status to the orders list", () => {
    expect(ordersInRangeHref(range, "PENDING")).toBe("/admin/orders?status=PENDING&from=2026-10-28&to=2026-11-26");
    expect(ordersInRangeHref(range)).toBe("/admin/orders?from=2026-10-28&to=2026-11-26");
  });

  it("links to orders, stock adjustments, the stock overview and COD settlements", () => {
    expect(orderHref("0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b")).toBe(
      "/admin/orders/0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
    );
    expect(adjustStockHref("abc-123")).toBe("/admin/inventory/adjustments?variantId=abc-123");
    expect(inventoryHref("low_stock")).toBe("/admin/inventory?stock=low_stock");
    expect(inventoryHref()).toBe("/admin/inventory");
    // "View all" low-stock alerts: out-of-stock items included (the low_stock filter leaves them out).
    expect(lowestStockFirstHref()).toBe("/admin/inventory?sort=available_asc");
    expect(COD_SETTLEMENTS_HREF).toBe("/admin/orders/cod-settlements");
  });
});
