"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";

import { getStatusMeta, type StatusTone } from "@/components/shared/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { DashboardOrderCounts, DashboardStatusCount } from "@/modules/dashboard/dashboard.types";

import { statusShares } from "./dashboard-figures";
import { type DateRange, ordersInRangeHref } from "./dashboard-range";
import { formatCount, InfoTip } from "./dashboard-ui";
import { METRIC_DEFINITIONS } from "./metric-definitions";

/** Bar colours per status tone — the same hues as the dots in `StatusBadge`. */
const TONE_BAR_CLASSES: Record<StatusTone, string> = {
  neutral: "bg-stone-500",
  muted: "bg-stone-400",
  info: "bg-sky-600",
  progress: "bg-indigo-500",
  transit: "bg-violet-500",
  warning: "bg-amber-500",
  success: "bg-emerald-500",
  danger: "bg-red-500",
};

const ROW_CLASS =
  "group grid grid-cols-[minmax(6.5rem,auto)_1fr_auto_auto] items-center gap-3 rounded-md px-2 py-2 text-sm outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50";

export interface OrderStatusOverviewProps {
  orders: DashboardOrderCounts | undefined;
  breakdown: DashboardStatusCount[] | undefined;
  range: DateRange | undefined;
  rangeLabel?: string;
  className?: string;
}

/** Orders placed in the period by current status, as a compact bar list; each row opens the filtered list. */
export function OrderStatusOverview({ orders, breakdown, range, rangeLabel, className }: OrderStatusOverviewProps) {
  const isLoading = !orders || !breakdown || !range;
  return (
    <section aria-labelledby="dashboard-status-title" className={className}>
      <Card className="h-full gap-4">
        <CardHeader className="gap-1">
          <CardTitle id="dashboard-status-title" className="flex items-center gap-1.5 text-base font-semibold">
            <h2>Orders by status</h2>
            <InfoTip label="orders by status">{METRIC_DEFINITIONS.orderStatus}</InfoTip>
          </CardTitle>
          <CardDescription>{rangeLabel ? `Placed ${rangeLabel}` : "Placed in this period"}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-1 flex-col gap-2 px-2">
          {isLoading ? (
            <div role="status" aria-label="Loading" className="flex flex-col gap-3 px-2">
              {Array.from({ length: 7 }, (_, index) => (
                <Skeleton key={index} className="h-5 w-full" />
              ))}
            </div>
          ) : (
            <>
              <ul className="flex flex-col">
                {statusShares(breakdown, orders.total).map((entry) => {
                  const { label, tone } = getStatusMeta("order", entry.status);
                  return (
                    <li key={entry.status}>
                      <Link href={ordersInRangeHref(range, entry.status)} className={ROW_CLASS}>
                        <span className="flex items-center gap-2 text-foreground">
                          <span
                            aria-hidden="true"
                            className={cn("size-2 shrink-0 rounded-full", TONE_BAR_CLASSES[tone])}
                          />
                          {label}
                        </span>
                        <span aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-muted">
                          <span
                            className={cn("block h-full rounded-full", TONE_BAR_CLASSES[tone])}
                            style={{ width: `${entry.width}%` }}
                          />
                        </span>
                        <span className="min-w-8 text-right font-semibold text-foreground tabular-nums">
                          {formatCount(entry.count)}
                          <span className="sr-only">
                            {` ${entry.count === 1 ? "order" : "orders"} (${entry.percent}%) — view them`}
                          </span>
                        </span>
                        <ChevronRight
                          aria-hidden="true"
                          className="size-4 text-muted-foreground/60 group-hover:text-foreground"
                        />
                      </Link>
                    </li>
                  );
                })}
              </ul>
              <Link
                href={ordersInRangeHref(range)}
                className={cn(ROW_CLASS, "mt-auto grid-cols-[1fr_auto_auto] border-t pt-3 font-medium")}
              >
                <span className="text-foreground">All orders</span>
                <span className="min-w-8 text-right font-semibold text-foreground tabular-nums">
                  {formatCount(orders.total)}
                  <span className="sr-only"> — view them</span>
                </span>
                <ChevronRight
                  aria-hidden="true"
                  className="size-4 text-muted-foreground/60 group-hover:text-foreground"
                />
              </Link>
            </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
