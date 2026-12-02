/**
 * Dashboard rules (pure, client-safe): reporting-period resolution, the PostgreSQL spelling of the
 * business time zone and the roll-up of per-status order aggregates into the order counts and sales
 * figures. Metric definitions: dashboard.types.ts; requirements: project.md §5.
 */
import { addDaysToDateOnly, daysBetween, isValidDateOnly, toZonedDateOnly } from "@/lib/datetime";
import { roundDiv } from "@/lib/money";
import { ORDER_STATUSES, type OrderStatusValue, SALES_STATUSES } from "@/modules/orders/orders.rules";

import type { DashboardOrderCounts, DashboardStatusCount } from "./dashboard.types";

/** Length of the default period: the last 30 business-local days, ending today. */
export const DASHBOARD_DEFAULT_RANGE_DAYS = 30;
/** Longest period that can be requested, in days (inclusive) — a full leap year. */
export const DASHBOARD_MAX_RANGE_DAYS = 366;
export const DASHBOARD_RECENT_ORDERS_LIMIT = 8;
export const DASHBOARD_LOW_STOCK_LIMIT = 10;
export const DASHBOARD_BEST_SELLERS_LIMIT = 5;

/** Optional period filter: business-local "YYYY-MM-DD" dates, both inclusive (GET /dashboard query). */
export interface DashboardQuery {
  from?: string;
  to?: string;
}

/** A resolved reporting period. */
export interface DashboardPeriod {
  /** First business-local day (inclusive). */
  from: string;
  /** Last business-local day (inclusive). */
  to: string;
  /** Number of days from `from` to `to`, both included. */
  days: number;
}

export interface DashboardRangeIssue {
  path: "from" | "to";
  /** Plain-language explanation for the shop owner. */
  message: string;
}

export type DashboardPeriodResult = { ok: true; period: DashboardPeriod } | { ok: false; issue: DashboardRangeIssue };

function invalid(path: DashboardRangeIssue["path"], message: string): DashboardPeriodResult {
  return { ok: false, issue: { path, message } };
}

/**
 * Resolves the reporting period of a dashboard request:
 * - `to` defaults to today in the business time zone (the business-local date of `now`);
 * - `from` defaults to the 30-day period ending on `to` (`to` − 29 days);
 * - `from` must be on or before `to`, and the period may cover at most 366 days.
 */
export function resolveDashboardPeriod(query: DashboardQuery, timeZone: string, now: Date): DashboardPeriodResult {
  if (query.from !== undefined && !isValidDateOnly(query.from)) return invalid("from", "Use the format YYYY-MM-DD.");
  if (query.to !== undefined && !isValidDateOnly(query.to)) return invalid("to", "Use the format YYYY-MM-DD.");

  const to = query.to ?? toZonedDateOnly(now, timeZone);
  const from = query.from ?? addDaysToDateOnly(to, -(DASHBOARD_DEFAULT_RANGE_DAYS - 1));
  if (from > to) {
    return query.to === undefined
      ? invalid("from", `The start date cannot be after today (${to}).`)
      : invalid("to", "The end date must be on or after the start date.");
  }
  const days = daysBetween(from, to) + 1;
  if (days > DASHBOARD_MAX_RANGE_DAYS) {
    return invalid(
      "from",
      `The date range can cover at most ${DASHBOARD_MAX_RANGE_DAYS} days (${days} days selected).`,
    );
  }
  return { ok: true, period: { from, to, days } };
}

const FIXED_OFFSET = /^([+-])(\d{2}):(\d{2})$/;

/**
 * Spelling of a business time zone for PostgreSQL `AT TIME ZONE`, so that SQL day bucketing agrees
 * with the Intl-based helpers in `@/lib/datetime` that compute the range boundaries:
 * - names are canonicalized with Intl ("IST" → "Asia/Calcutta", "asia/kolkata" → "Asia/Calcutta"),
 *   because PostgreSQL reads an abbreviation such as "IST" from its own table (Israel, UTC+02:00);
 * - fixed offsets are rewritten in POSIX form ("+05:30" → "-05:30"), because PostgreSQL reads a bare
 *   offset as a POSIX zone, where positive means west of Greenwich.
 * Throws a RangeError for a time zone Intl does not know.
 */
export function toPostgresTimeZone(timeZone: string): string {
  const canonical = new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions().timeZone;
  const offset = FIXED_OFFSET.exec(canonical);
  if (!offset) return canonical;
  return `${offset[1] === "+" ? "-" : "+"}${offset[2]}:${offset[3]}`;
}

/** Σ for the orders placed in the period that currently have one status. */
export interface OrderStatusAggregate {
  status: OrderStatusValue;
  count: number;
  /** Σ grand total (paise). */
  grandTotal: number;
  /** Σ over the orders' lines of (line total − GST included) − unit cost × quantity (paise). */
  grossProfit: number;
}

/** Order counts and sales figures derived from the per-status aggregates of one period. */
export interface OrderRollup {
  orders: DashboardOrderCounts;
  statusBreakdown: DashboardStatusCount[];
  totalSales: number;
  orderCountForSales: number;
  averageOrderValue: number;
  grossProfit: number;
}

/** Average order value in paise, rounded half up; 0 when there are no orders. */
export function averageOrderValue(totalSales: number, orderCount: number): number {
  return orderCount > 0 ? roundDiv(totalSales, orderCount) : 0;
}

/**
 * Rolls per-status aggregates up into the order counts (every status, zero-filled, lifecycle order)
 * and the sales figures, which include only the sales statuses (CONFIRMED, PACKED, SHIPPED, DELIVERED).
 */
export function rollUpOrders(aggregates: readonly OrderStatusAggregate[]): OrderRollup {
  const byStatus = new Map<OrderStatusValue, OrderStatusAggregate>();
  for (const aggregate of aggregates) {
    const existing = byStatus.get(aggregate.status);
    byStatus.set(
      aggregate.status,
      existing
        ? {
            status: aggregate.status,
            count: existing.count + aggregate.count,
            grandTotal: existing.grandTotal + aggregate.grandTotal,
            grossProfit: existing.grossProfit + aggregate.grossProfit,
          }
        : aggregate,
    );
  }
  const count = (status: OrderStatusValue) => byStatus.get(status)?.count ?? 0;
  // Website orders waiting for their online payment are not counted (see loadOrderAggregates).
  const statusBreakdown = ORDER_STATUSES.filter((status) => status !== "AWAITING_PAYMENT").map((status) => ({
    status,
    count: count(status),
  }));

  let totalSales = 0;
  let orderCountForSales = 0;
  let grossProfit = 0;
  for (const status of SALES_STATUSES) {
    const aggregate = byStatus.get(status);
    if (!aggregate) continue;
    totalSales += aggregate.grandTotal;
    orderCountForSales += aggregate.count;
    grossProfit += aggregate.grossProfit;
  }

  return {
    orders: {
      total: statusBreakdown.reduce((sum, entry) => sum + entry.count, 0),
      pending: count("PENDING"),
      confirmed: count("CONFIRMED"),
      packed: count("PACKED"),
      shipped: count("SHIPPED"),
      delivered: count("DELIVERED"),
      cancelled: count("CANCELLED"),
      returned: count("RETURNED"),
    },
    statusBreakdown,
    totalSales,
    orderCountForSales,
    averageOrderValue: averageOrderValue(totalSales, orderCountForSales),
    grossProfit,
  };
}
