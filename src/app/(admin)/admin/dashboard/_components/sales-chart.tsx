"use client";

import { ChartColumn } from "lucide-react";
import * as React from "react";
import { Bar, BarChart, CartesianGrid, type TooltipContentProps, XAxis, YAxis } from "recharts";

import { EmptyState } from "@/components/shared/empty-state";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatINR, formatINRCompact } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { DashboardSalesPoint } from "@/modules/dashboard/dashboard.types";

import { summarizeSalesSeries } from "./dashboard-figures";
import { formatDayLong, formatDayShort } from "./dashboard-range";
import { formatCount, InfoTip } from "./dashboard-ui";
import { METRIC_DEFINITIONS } from "./metric-definitions";

type Metric = "sales" | "orders";
type View = Metric | "table";

const chartConfig = {
  sales: { label: "Sales", color: "var(--chart-1)" },
  orders: { label: "Orders", color: "var(--chart-1)" },
} satisfies ChartConfig;

const CHART_HEIGHT = "h-64 sm:h-72";

/** Hover/focus read-out for one day: both figures, values first (the reader already knows the day). */
function DayTooltip({
  active,
  payload,
  metric,
}: Partial<Pick<TooltipContentProps, "active" | "payload">> & { metric: Metric }) {
  const point = payload?.[0]?.payload as DashboardSalesPoint | undefined;
  if (!active || !point) return null;
  const rows: { key: Metric; label: string; value: string }[] = [
    { key: "sales", label: "Sales", value: formatINR(point.sales) },
    { key: "orders", label: point.orders === 1 ? "Order" : "Orders", value: formatCount(point.orders) },
  ];
  return (
    <div className="grid min-w-44 gap-1.5 rounded-lg border border-border/60 bg-background px-3 py-2 text-xs shadow-lg">
      <p className="font-medium text-foreground">{formatDayLong(point.date)}</p>
      {rows.map((row) => (
        <div key={row.key} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <span
              aria-hidden="true"
              className={cn(
                "h-0.5 w-3 rounded-full",
                row.key !== metric
                  ? "bg-transparent"
                  : metric === "sales"
                    ? "bg-(--color-sales)"
                    : "bg-(--color-orders)",
              )}
            />
            {row.label}
          </span>
          <span className="font-semibold text-foreground tabular-nums">{row.value}</span>
        </div>
      ))}
    </div>
  );
}

function DailyBars({ series, metric }: { series: DashboardSalesPoint[]; metric: Metric }) {
  return (
    <ChartContainer config={chartConfig} className={cn("aspect-auto w-full", CHART_HEIGHT)}>
      {/* Room on the left for the amounts to grow with wider letter spacing (WCAG 1.4.12) without being cut. */}
      <BarChart data={series} margin={{ top: 8, right: 4, bottom: 0, left: 16 }} accessibilityLayer>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="date"
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          minTickGap={20}
          tickFormatter={(value: string) => formatDayShort(value)}
        />
        <YAxis
          width="auto"
          tickLine={false}
          axisLine={false}
          tickMargin={4}
          allowDecimals={false}
          tickFormatter={(value: number) => (metric === "sales" ? formatINRCompact(value) : formatCount(value))}
        />
        <ChartTooltip cursor={{ fill: "var(--muted)" }} content={<DayTooltip metric={metric} />} />
        <Bar
          dataKey={metric}
          name={chartConfig[metric].label}
          fill={`var(--color-${metric})`}
          radius={[4, 4, 0, 0]}
          maxBarSize={24}
          isAnimationActive={false}
        />
      </BarChart>
    </ChartContainer>
  );
}

function DailyTable({ series }: { series: DashboardSalesPoint[] }) {
  const summary = summarizeSalesSeries(series);
  return (
    <div className={cn("overflow-y-auto rounded-lg border", CHART_HEIGHT)}>
      <Table>
        <TableHeader className="sticky top-0 z-10 bg-card">
          <TableRow>
            <TableHead scope="col">Day</TableHead>
            <TableHead scope="col" className="text-right">
              Orders
            </TableHead>
            <TableHead scope="col" className="text-right">
              Sales
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {series.map((point) => (
            <TableRow
              key={point.date}
              className={cn(point.orders === 0 && point.sales === 0 && "text-muted-foreground")}
            >
              <TableCell>{formatDayLong(point.date)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatCount(point.orders)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatINR(point.sales)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell>Total</TableCell>
            <TableCell className="text-right tabular-nums">{formatCount(summary.orders)}</TableCell>
            <TableCell className="text-right tabular-nums">{formatINR(summary.sales)}</TableCell>
          </TableRow>
        </TableFooter>
      </Table>
    </div>
  );
}

export interface SalesChartCardProps {
  /** Zero-filled daily series from the API; undefined while loading. */
  series: DashboardSalesPoint[] | undefined;
  /** "28 Oct – 26 Nov 2026" */
  rangeLabel?: string;
  className?: string;
}

/** Daily sales (or orders) for the period as columns, with a table view of the same numbers. */
export function SalesChartCard({ series, rangeLabel, className }: SalesChartCardProps) {
  const [view, setView] = React.useState<View>("sales");
  const titleId = React.useId();
  const summary = series ? summarizeSalesSeries(series) : null;
  const hasSales = Boolean(summary && summary.daysWithSales > 0);

  const description = !summary ? (
    <Skeleton className="h-4 w-56" />
  ) : summary.bestDay ? (
    <>
      Best day: {formatDayLong(summary.bestDay.date)} — {formatINR(summary.bestDay.sales)} from{" "}
      {formatCount(summary.bestDay.orders)} {summary.bestDay.orders === 1 ? "order" : "orders"}
    </>
  ) : (
    <>Sales and orders per day</>
  );

  return (
    <section aria-labelledby={titleId} className={className}>
      <Tabs value={view} onValueChange={(value) => setView(value as View)} className="h-full">
        <Card className="h-full gap-4">
          <CardHeader className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              <CardTitle id={titleId} className="flex items-center gap-1.5 text-base font-semibold">
                <h2>Daily sales</h2>
                <InfoTip label="daily sales">{METRIC_DEFINITIONS.salesSeries}</InfoTip>
              </CardTitle>
              <CardDescription>{description}</CardDescription>
            </div>
            <TabsList aria-label="Chart view" className="shrink-0">
              <TabsTrigger value="sales" className="px-2.5">
                Sales (₹)
              </TabsTrigger>
              <TabsTrigger value="orders" className="px-2.5">
                Orders
              </TabsTrigger>
              <TabsTrigger value="table" className="px-2.5">
                Table
              </TabsTrigger>
            </TabsList>
          </CardHeader>
          <CardContent className="flex-1">
            {!series || !summary ? (
              <Skeleton className={cn("w-full rounded-lg", CHART_HEIGHT)} />
            ) : (
              <>
                <p className="sr-only">
                  {hasSales
                    ? `${formatCount(summary.orders)} orders worth ${formatINR(summary.sales)} over ${summary.days} days; sales on ${summary.daysWithSales} of them. The table view lists every day.`
                    : `No sales over ${summary.days} days.`}
                </p>
                <TabsContent value="sales">
                  {hasSales ? (
                    <DailyBars series={series} metric="sales" />
                  ) : (
                    <NoSales className={CHART_HEIGHT} rangeLabel={rangeLabel} />
                  )}
                </TabsContent>
                <TabsContent value="orders">
                  {hasSales ? (
                    <DailyBars series={series} metric="orders" />
                  ) : (
                    <NoSales className={CHART_HEIGHT} rangeLabel={rangeLabel} />
                  )}
                </TabsContent>
                <TabsContent value="table">
                  <DailyTable series={series} />
                </TabsContent>
              </>
            )}
          </CardContent>
        </Card>
      </Tabs>
    </section>
  );
}

function NoSales({ className, rangeLabel }: { className?: string; rangeLabel?: string }) {
  return (
    <EmptyState
      bordered={false}
      icon={ChartColumn}
      title={rangeLabel ? `No sales from ${rangeLabel}` : "No sales in this period"}
      description="Days with confirmed, packed, shipped or delivered orders will show up here."
      className={cn("justify-center rounded-lg bg-muted/30", className)}
    />
  );
}
