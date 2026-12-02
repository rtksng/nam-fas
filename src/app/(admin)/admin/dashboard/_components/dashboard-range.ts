/**
 * Dashboard reporting period (pure, client-safe): the quick ranges in the business time zone, the URL
 * representation (`?range=7d` or `?from=YYYY-MM-DD&to=YYYY-MM-DD`), validation of a custom range with
 * the API's own rules and messages (`resolveDashboardPeriod`), display labels and the links that carry
 * the period to other admin pages.
 */
import type { OrderStatus } from "@/generated/prisma/enums";
import { ROUTES } from "@/config/constants";
import { addDaysToDateOnly, daysBetween, isValidDateOnly, toZonedDateOnly } from "@/lib/datetime";
import {
  DASHBOARD_DEFAULT_RANGE_DAYS,
  type DashboardRangeIssue,
  resolveDashboardPeriod,
} from "@/modules/dashboard/dashboard.rules";

/** Quick ranges offered above the dashboard, in display order. */
export const DASHBOARD_PRESETS = ["today", "7d", "30d", "this-month", "last-month"] as const;
export type DashboardPreset = (typeof DASHBOARD_PRESETS)[number];

/** Same period as the API default: the last 30 business-local days, ending today. */
export const DEFAULT_DASHBOARD_PRESET: DashboardPreset = "30d";

export const DASHBOARD_PRESET_LABELS: Record<DashboardPreset, string> = {
  today: "Today",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  "this-month": "This month",
  "last-month": "Last month",
};

/** Inclusive business-local dates ("YYYY-MM-DD"), as sent to GET /dashboard. */
export interface DateRange {
  from: string;
  to: string;
}

export type DashboardRangeSelection =
  { kind: "preset"; preset: DashboardPreset } | { kind: "custom"; from: string; to: string };

/** Minimal read interface satisfied by URLSearchParams and Next's ReadonlyURLSearchParams. */
export interface SearchParamsReader {
  get(name: string): string | null;
  toString(): string;
}

/** Today's date in the business time zone (the server and the API use the same definition). */
export function businessToday(now: Date, timeZone: string): string {
  return toZonedDateOnly(now, timeZone);
}

function startOfMonth(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

/** The dates of a quick range, relative to `today` (a business-local date). */
export function presetRange(preset: DashboardPreset, today: string): DateRange {
  switch (preset) {
    case "today":
      return { from: today, to: today };
    case "7d":
      return { from: addDaysToDateOnly(today, -6), to: today };
    case "30d":
      return { from: addDaysToDateOnly(today, -(DASHBOARD_DEFAULT_RANGE_DAYS - 1)), to: today };
    case "this-month":
      return { from: startOfMonth(today), to: today };
    case "last-month": {
      const lastDayOfPreviousMonth = addDaysToDateOnly(startOfMonth(today), -1);
      return { from: startOfMonth(lastDayOfPreviousMonth), to: lastDayOfPreviousMonth };
    }
  }
}

export function isDashboardPreset(value: unknown): value is DashboardPreset {
  return typeof value === "string" && (DASHBOARD_PRESETS as readonly string[]).includes(value);
}

/** URL values are user-editable: trim them and cap their length (they end up in a query key). */
function readParam(params: SearchParamsReader, name: string): string | undefined {
  const value = params.get(name)?.trim().slice(0, 20);
  return value ? value : undefined;
}

/**
 * Reads the period from the URL. `from`/`to` win over `range`; a missing end is resolved like the API
 * does (`to` = today, `from` = `to` − 29 days). Invalid dates are kept as typed so the API can explain
 * what is wrong; anything else falls back to the last 30 days.
 */
export function parseDashboardRange(params: SearchParamsReader, today: string): DashboardRangeSelection {
  const from = readParam(params, "from");
  const to = readParam(params, "to");
  if (from || to) {
    const end = to ?? today;
    const start = from ?? (isValidDateOnly(end) ? addDaysToDateOnly(end, -(DASHBOARD_DEFAULT_RANGE_DAYS - 1)) : end);
    return { kind: "custom", from: start, to: end };
  }
  const preset = readParam(params, "range");
  return { kind: "preset", preset: isDashboardPreset(preset) ? preset : DEFAULT_DASHBOARD_PRESET };
}

/** The dates requested from the API for a selection. */
export function selectionRange(selection: DashboardRangeSelection, today: string): DateRange {
  return selection.kind === "preset"
    ? presetRange(selection.preset, today)
    : { from: selection.from, to: selection.to };
}

/**
 * New search params for a selection: the default quick range leaves the URL clean, other quick ranges
 * stay relative (`?range=7d` still means "the last 7 days" tomorrow), custom ranges are explicit dates.
 * Unrelated params are kept.
 */
export function dashboardRangeSearchParams(
  current: SearchParamsReader,
  selection: DashboardRangeSelection,
): URLSearchParams {
  const next = new URLSearchParams(current.toString());
  next.delete("range");
  next.delete("from");
  next.delete("to");
  if (selection.kind === "custom") {
    next.set("from", selection.from);
    next.set("to", selection.to);
  } else if (selection.preset !== DEFAULT_DASHBOARD_PRESET) {
    next.set("range", selection.preset);
  }
  return next;
}

/** The quick range that covers exactly these dates today, if any (so a custom range can be named). */
export function matchingPreset(range: DateRange, today: string): DashboardPreset | null {
  return (
    DASHBOARD_PRESETS.find((preset) => {
      const candidate = presetRange(preset, today);
      return candidate.from === range.from && candidate.to === range.to;
    }) ?? null
  );
}

export type CustomRangeResult = { ok: true; range: DateRange } | { ok: false; issue: DashboardRangeIssue };

/**
 * Checks a custom range typed by the admin with the same rules and messages as GET /dashboard
 * (valid dates, start on or before end, at most 366 days).
 */
export function validateCustomRange(input: { from: string; to: string }): CustomRangeResult {
  const from = input.from.trim();
  const to = input.to.trim();
  if (!from) return { ok: false, issue: { path: "from", message: "Choose a start date." } };
  if (!to) return { ok: false, issue: { path: "to", message: "Choose an end date." } };
  // Both dates are given, so the time zone and "now" arguments are not used.
  const resolved = resolveDashboardPeriod({ from, to }, "UTC", new Date(0));
  if (!resolved.ok) return { ok: false, issue: resolved.issue };
  return { ok: true, range: { from: resolved.period.from, to: resolved.period.to } };
}

/** Number of days in the period, both ends included (0 when a date is invalid). */
export function rangeDayCount(range: DateRange): number {
  if (!isValidDateOnly(range.from) || !isValidDateOnly(range.to)) return 0;
  return daysBetween(range.from, range.to) + 1;
}

// ───────────── Labels ─────────────

const dayMonthFormat = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const dayMonthYearFormat = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const weekdayFormat = new Intl.DateTimeFormat("en-IN", { weekday: "short", timeZone: "UTC" });

function dateOnlyToDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

/** "2026-11-26" → "26 Nov" (chart axis). Invalid input is returned unchanged. */
export function formatDayShort(date: string): string {
  return isValidDateOnly(date) ? dayMonthFormat.format(dateOnlyToDate(date)) : date;
}

/** "2026-11-26" → "26 Nov 2026". */
export function formatDay(date: string): string {
  return isValidDateOnly(date) ? dayMonthYearFormat.format(dateOnlyToDate(date)) : date;
}

/** "2026-11-26" → "Thu, 26 Nov 2026" (chart tooltip and table). */
export function formatDayLong(date: string): string {
  if (!isValidDateOnly(date)) return date;
  const value = dateOnlyToDate(date);
  return `${weekdayFormat.format(value)}, ${dayMonthYearFormat.format(value)}`;
}

/** "28 Oct – 26 Nov 2026", "15 Dec 2025 – 14 Jan 2026" or "26 Nov 2026" for a single day. */
export function formatRangeLabel(range: DateRange): string {
  if (!isValidDateOnly(range.from) || !isValidDateOnly(range.to)) return `${range.from} – ${range.to}`;
  if (range.from === range.to) return formatDay(range.from);
  const sameYear = range.from.slice(0, 4) === range.to.slice(0, 4);
  return `${sameYear ? formatDayShort(range.from) : formatDay(range.from)} – ${formatDay(range.to)}`;
}

/** What the range button says: the quick range's name, or "Custom range". */
export function selectionTitle(selection: DashboardRangeSelection, today: string): string {
  if (selection.kind === "preset") return DASHBOARD_PRESET_LABELS[selection.preset];
  const preset = matchingPreset(selection, today);
  return preset ? DASHBOARD_PRESET_LABELS[preset] : "Custom range";
}

// ───────────── Links to other admin pages ─────────────

function withQuery(path: string, query: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value) params.set(key, value);
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

/** Orders placed in the period, optionally with one status: /admin/orders?status=…&from=…&to=… */
export function ordersInRangeHref(range: DateRange, status?: OrderStatus): string {
  return withQuery(ROUTES.orders, { status, from: range.from, to: range.to });
}

export function orderHref(orderId: string): string {
  return `${ROUTES.orders}/${encodeURIComponent(orderId)}`;
}

export function productHref(productId: string): string {
  return `${ROUTES.products}/${encodeURIComponent(productId)}`;
}

/** Stock adjustment form for one SKU. */
export function adjustStockHref(variantId: string): string {
  return withQuery(ROUTES.inventoryAdjustments, { variantId });
}

/** Stock overview filtered by stock level. */
export function inventoryHref(stock?: "low_stock" | "out_of_stock"): string {
  return withQuery(ROUTES.inventory, { stock });
}

/**
 * Every stock item, lowest available first: out of stock, then low stock, like the low-stock alerts.
 * (The `low_stock` filter leaves out the out-of-stock items those alerts list first.)
 */
export function lowestStockFirstHref(): string {
  return withQuery(ROUTES.inventory, { sort: "available_asc" });
}

/** COD remittances still owed by couriers. */
export const COD_SETTLEMENTS_HREF = `${ROUTES.orders}/cod-settlements`;
