/**
 * Small derived figures for the dashboard panels (pure, client-safe). Every input comes from
 * GET /dashboard; nothing here invents data.
 */
import type { DashboardSalesPoint, DashboardStatusCount } from "@/modules/dashboard/dashboard.types";

export interface SalesSeriesSummary {
  /** Σ sales over the series (equals `finance.totalSales` for the same period). */
  sales: number;
  /** Σ orders over the series (equals `finance.orderCountForSales`). */
  orders: number;
  days: number;
  daysWithSales: number;
  /** The day with the highest sales (earliest on ties); null when nothing was sold. */
  bestDay: DashboardSalesPoint | null;
}

export function summarizeSalesSeries(series: readonly DashboardSalesPoint[]): SalesSeriesSummary {
  let sales = 0;
  let orders = 0;
  let daysWithSales = 0;
  let bestDay: DashboardSalesPoint | null = null;
  for (const point of series) {
    sales += point.sales;
    orders += point.orders;
    if (point.orders > 0 || point.sales > 0) daysWithSales += 1;
    if (point.sales > 0 && (!bestDay || point.sales > bestDay.sales)) bestDay = point;
  }
  return { sales, orders, days: series.length, daysWithSales, bestDay };
}

/**
 * Bar width (percent of the track) for `value` against `reference`: proportional, but a non-zero value
 * always gets a visible sliver.
 */
export function barPercent(value: number, reference: number, minVisible = 2): number {
  if (value <= 0 || reference <= 0) return 0;
  return Math.min(100, Math.max(minVisible, (value / reference) * 100));
}

/** Share of the total as a whole percentage for labels: 1 of 3 → 33. */
export function sharePercent(value: number, total: number): number {
  return total > 0 ? Math.round((value / total) * 100) : 0;
}

export interface StatusShare extends DashboardStatusCount {
  /** Whole-number share of all orders in the period. */
  percent: number;
  /** Bar width (percent of the track). */
  width: number;
}

/** Order counts per status with their share of all orders placed in the period. */
export function statusShares(breakdown: readonly DashboardStatusCount[], total: number): StatusShare[] {
  return breakdown.map((entry) => ({
    ...entry,
    percent: sharePercent(entry.count, total),
    width: barPercent(entry.count, total),
  }));
}
