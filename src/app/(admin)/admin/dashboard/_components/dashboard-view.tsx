"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CalendarX2, Store } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import * as React from "react";

import { useBusinessSettings } from "@/components/providers/settings-provider";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/config/constants";
import { apiGet, fieldErrorsFromApiError, getErrorMessage, isApiError } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import type { DashboardData } from "@/modules/dashboard/dashboard.types";

import { BestSellersCard, LowStockCard, RecentOrdersCard } from "./dashboard-lists";
import {
  businessToday,
  dashboardRangeSearchParams,
  type DashboardRangeSelection,
  DEFAULT_DASHBOARD_PRESET,
  formatRangeLabel,
  parseDashboardRange,
  selectionRange,
  validateCustomRange,
} from "./dashboard-range";
import { CatalogStockCard, CustomersCard, MoneySection, SalesProfitSection } from "./dashboard-sections";
import { DateRangePicker } from "./date-range-picker";
import { OrderStatusOverview } from "./order-status-overview";
import { SalesChartCard } from "./sales-chart";

export interface DashboardViewProps {
  /** Today in the business time zone, from the server clock. */
  today: string;
}

/**
 * Business overview for a reporting period kept in the URL. One request (GET /dashboard) feeds every
 * panel, so all figures describe the same snapshot; while a new period loads, the previous figures stay
 * on screen, dimmed.
 */
export function DashboardView({ today: serverToday }: DashboardViewProps) {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const { timeZone } = useBusinessSettings();
  const today = useBusinessToday(serverToday, timeZone);
  const selection = parseDashboardRange(searchParams, today);
  const range = selectionRange(selection, today);
  // Dates typed into the URL by hand: explained with the API's own rules and plain words, not requested.
  const rangeCheck = selection.kind === "custom" ? validateCustomRange(range) : null;
  const rangeIssue = rangeCheck && !rangeCheck.ok ? rangeCheck.issue : null;

  const query = useQuery({
    queryKey: queryKeys.dashboard(range),
    queryFn: ({ signal }) => apiGet<DashboardData>("/dashboard", { from: range.from, to: range.to }, { signal }),
    placeholderData: keepPreviousData,
    enabled: rangeIssue === null,
  });

  const changeRange = React.useCallback(
    (next: DashboardRangeSelection) => {
      // Same mechanism as the list pages: Next.js syncs replaceState with useSearchParams.
      const params = dashboardRangeSearchParams(new URLSearchParams(window.location.search), next);
      const search = params.toString();
      window.history.replaceState(null, "", search ? `${pathname}?${search}` : pathname);
    },
    [pathname],
  );
  const resetRange = () => changeRange({ kind: "preset", preset: DEFAULT_DASHBOARD_PRESET });

  const data = query.data;
  // A disabled query still shows the previous period as placeholder data: that is not "updating".
  const isRefreshing = rangeIssue === null && query.isPlaceholderData;

  return (
    <>
      <PageHeader
        title="Dashboard"
        description="How your shop is doing: sales, money, orders and stock."
        actions={
          <DateRangePicker
            selection={selection}
            range={range}
            today={today}
            timeZone={timeZone}
            isUpdating={isRefreshing}
            onChange={changeRange}
          />
        }
      />
      {rangeIssue ? (
        <RangeProblem message={rangeIssue.message} onReset={resetRange} />
      ) : query.isError ? (
        <DashboardError
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
          onReset={resetRange}
        />
      ) : (
        <div
          aria-busy={!data || isRefreshing || undefined}
          className={cn("flex flex-col gap-8 transition-opacity duration-200", isRefreshing && "opacity-60")}
        >
          <DashboardContent data={data} />
        </div>
      )}
    </>
  );
}

function DashboardContent({ data }: { data: DashboardData | undefined }) {
  const range = data ? { from: data.range.from, to: data.range.to } : undefined;
  const rangeLabel = range ? formatRangeLabel(range) : undefined;
  const hasOrders = !data || data.recentOrders.length > 0;
  const hasProducts = !data || data.catalog.totalProducts > 0;

  if (!hasOrders && !hasProducts) return <WelcomePanel hasProducts={false} />;

  return (
    <>
      {hasOrders ? (
        <>
          <SalesProfitSection finance={data?.finance} rangeLabel={rangeLabel} />
          <MoneySection finance={data?.finance} rangeLabel={rangeLabel} />
          <div className="grid gap-6 *:min-w-0 lg:grid-cols-3">
            <SalesChartCard series={data?.salesSeries} rangeLabel={rangeLabel} className="lg:col-span-2" />
            <OrderStatusOverview
              orders={data?.orders}
              breakdown={data?.statusBreakdown}
              range={range}
              rangeLabel={rangeLabel}
            />
          </div>
          <div className="grid gap-6 *:min-w-0 lg:grid-cols-3">
            <RecentOrdersCard orders={data?.recentOrders} className="lg:col-span-2" />
            <BestSellersCard sellers={data?.bestSellers} rangeLabel={rangeLabel} />
          </div>
        </>
      ) : (
        <WelcomePanel hasProducts />
      )}
      <LowStockCard items={data?.lowStock} skuCount={data?.inventory.skuCount} />
      <div className="grid gap-6 *:min-w-0 lg:grid-cols-3">
        <CatalogStockCard catalog={data?.catalog} inventory={data?.inventory} className="lg:col-span-2" />
        <CustomersCard customers={data?.customers} rangeLabel={rangeLabel} />
      </div>
    </>
  );
}

/** First-run state: no order has ever been recorded. */
function WelcomePanel({ hasProducts }: { hasProducts: boolean }) {
  return (
    <EmptyState
      icon={Store}
      title="Welcome! Your dashboard is ready"
      description={
        hasProducts
          ? "You have products but no orders yet. Record your first order and your sales, payments and order status will show up here."
          : "Start by adding the sarees you sell, then record your first order. Sales, payments, orders and stock will show up here as you go."
      }
      className="py-12"
      action={
        <>
          <Button asChild variant={hasProducts ? "outline" : "default"}>
            <Link href={ROUTES.productNew}>Add a product</Link>
          </Button>
          <Button asChild variant={hasProducts ? "default" : "outline"}>
            <Link href={ROUTES.orderNew}>Create your first order</Link>
          </Button>
        </>
      }
    />
  );
}

function DashboardError({
  error,
  retrying,
  onRetry,
  onReset,
}: {
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
  onReset: () => void;
}) {
  // A period the API rejected after all: show its own explanation.
  if (isApiError(error, "VALIDATION_ERROR")) {
    const message = fieldErrorsFromApiError(error)[0]?.message ?? getErrorMessage(error);
    return <RangeProblem message={message} onReset={onReset} />;
  }
  return <ErrorState title="The dashboard could not be loaded" error={error} onRetry={onRetry} retrying={retrying} />;
}

function RangeProblem({ message, onReset }: { message: string; onReset: () => void }) {
  return (
    <EmptyState
      icon={CalendarX2}
      title="This date range can't be shown"
      description={message}
      action={<Button onClick={onReset}>Show the last 30 days</Button>}
      className="flex-none py-12"
    />
  );
}

/**
 * Today in the business time zone. It starts as the server's date; while the page stays open it follows
 * the browser clock (checked every minute and whenever the tab is shown again), so a dashboard left open
 * overnight moves on to the new day instead of showing yesterday as "Today". The browser clock is only
 * trusted when it gave the same date as the server when the page opened, and the date never goes back.
 */
function useBusinessToday(serverToday: string, timeZone: string): string {
  const [clientToday, setClientToday] = React.useState<string | null>(null);
  React.useEffect(() => {
    const browserToday = (): string | null => {
      try {
        return businessToday(new Date(), timeZone);
      } catch {
        return null; // This browser does not know the time zone.
      }
    };
    if (browserToday() !== serverToday) return;
    const update = () => setClientToday(browserToday());
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") update();
    };
    const timer = window.setInterval(update, 60_000);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [serverToday, timeZone]);
  return clientToday !== null && clientToday > serverToday ? clientToday : serverToday;
}
