"use client";

import {
  Banknote,
  Clock,
  HandCoins,
  IndianRupee,
  ReceiptText,
  ShoppingBag,
  TrendingUp,
  Truck,
  Undo2,
} from "lucide-react";
import Link from "next/link";
import type * as React from "react";

import { StatCard } from "@/components/shared/stat-card";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ROUTES } from "@/config/constants";
import { formatINR } from "@/lib/money";
import { cn } from "@/lib/utils";
import type {
  DashboardCatalog,
  DashboardCustomers,
  DashboardFinance,
  DashboardInventory,
} from "@/modules/dashboard/dashboard.types";

import { COD_SETTLEMENTS_HREF, inventoryHref } from "./dashboard-range";
import { formatCount, GroupLabel, MetricSection, MiniStat, TileMoney } from "./dashboard-ui";
import { METRIC_DEFINITIONS } from "./metric-definitions";

const INLINE_LINK_CLASS =
  "rounded-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none";

function InlineLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className={INLINE_LINK_CLASS}>
      {children}
    </Link>
  );
}

// ───────────── Sales & profit ─────────────

export function SalesProfitSection({ finance, rangeLabel }: { finance?: DashboardFinance; rangeLabel?: string }) {
  const isLoading = !finance;
  return (
    <MetricSection
      id="dashboard-sales"
      title="Sales & profit"
      caption={rangeLabel ? `Orders placed ${rangeLabel}` : "Orders placed in this period"}
    >
      <div className="grid gap-4 *:min-w-0 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          title="Total sales"
          icon={IndianRupee}
          value={finance ? <TileMoney value={finance.totalSales} /> : null}
          description="Revenue booked — not money received"
          tooltip={METRIC_DEFINITIONS.totalSales}
          isLoading={isLoading}
        />
        <StatCard
          title="Orders"
          icon={ShoppingBag}
          value={finance ? formatCount(finance.orderCountForSales) : null}
          description="Confirmed, packed, shipped or delivered"
          tooltip={METRIC_DEFINITIONS.orderCountForSales}
          isLoading={isLoading}
        />
        <StatCard
          title="Average order value"
          icon={ReceiptText}
          value={finance ? <TileMoney value={finance.averageOrderValue} /> : null}
          description="Total sales ÷ orders"
          tooltip={METRIC_DEFINITIONS.averageOrderValue}
          isLoading={isLoading}
        />
        <StatCard
          title="Gross profit"
          icon={TrendingUp}
          value={finance ? <TileMoney value={finance.grossProfit} /> : null}
          description="Before expenses — not net profit"
          tooltip={METRIC_DEFINITIONS.grossProfit}
          isLoading={isLoading}
        />
      </div>
    </MetricSection>
  );
}

// ───────────── Money ─────────────

export function MoneySection({ finance, rangeLabel }: { finance?: DashboardFinance; rangeLabel?: string }) {
  const isLoading = !finance;
  return (
    <MetricSection id="dashboard-money" title="Money" caption="Payments, refunds and what is still owed to you">
      <div className="flex flex-col gap-2">
        <GroupLabel>{rangeLabel ? `In this period · ${rangeLabel}` : "In this period"}</GroupLabel>
        <div className="grid gap-4 *:min-w-0 sm:grid-cols-2 lg:grid-cols-3">
          <StatCard
            title="Payments received"
            icon={Banknote}
            value={finance ? <TileMoney value={finance.paymentsReceived} /> : null}
            description="Money that reached your business"
            tooltip={METRIC_DEFINITIONS.paymentsReceived}
            isLoading={isLoading}
          />
          <StatCard
            title="COD collected by courier"
            icon={Truck}
            value={finance ? <TileMoney value={finance.codCollectedByCourier} /> : null}
            description={
              <>
                Cash couriers collected from customers ·{" "}
                <InlineLink href={COD_SETTLEMENTS_HREF}>COD settlements</InlineLink>
              </>
            }
            tooltip={METRIC_DEFINITIONS.codCollectedByCourier}
            isLoading={isLoading}
          />
          <StatCard
            title="Refunds"
            icon={Undo2}
            value={finance ? <TileMoney value={finance.refunds} /> : null}
            description="Paid back to customers"
            tooltip={METRIC_DEFINITIONS.refunds}
            isLoading={isLoading}
          />
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <GroupLabel>Still owed to you · right now (not affected by the dates)</GroupLabel>
        <div className="grid gap-4 *:min-w-0 sm:grid-cols-2 lg:grid-cols-3">
          <StatCard
            title="Pending payments"
            icon={Clock}
            value={finance ? <TileMoney value={finance.pendingPayments} /> : null}
            description="Not yet paid by customers"
            tooltip={METRIC_DEFINITIONS.pendingPayments}
            isLoading={isLoading}
          />
          <StatCard
            title="Pending COD settlements"
            icon={HandCoins}
            value={finance ? <TileMoney value={finance.pendingCodSettlements} /> : null}
            description={
              <>
                Not yet paid by couriers · <InlineLink href={COD_SETTLEMENTS_HREF}>Settle</InlineLink>
              </>
            }
            tooltip={METRIC_DEFINITIONS.pendingCodSettlements}
            isLoading={isLoading}
          />
          <MoneyGuide className="sm:col-span-2 lg:col-span-1" />
        </div>
      </div>
    </MetricSection>
  );
}

/** Plain-language reminder of how the money figures differ (the tooltips have the exact definitions). */
function MoneyGuide({ className }: { className?: string }) {
  return (
    <aside
      aria-label="How these figures differ"
      className={cn(
        "rounded-xl border border-dashed bg-muted/30 p-4 text-xs leading-relaxed text-muted-foreground",
        className,
      )}
    >
      <p className="mb-1.5 text-sm font-medium text-foreground">How these figures differ</p>
      <ul className="flex list-disc flex-col gap-1 pl-4">
        <li>
          <span className="font-medium text-foreground">Total sales</span> is what you sold, paid or not.
        </li>
        <li>
          <span className="font-medium text-foreground">Payments received</span> is money that actually reached you; COD
          cash counts once the courier pays it to you.
        </li>
        <li>
          <span className="font-medium text-foreground">Gross profit</span> is before shipping, courier and other
          expenses — it is not net profit.
        </li>
      </ul>
    </aside>
  );
}

// ───────────── Catalogue & stock ─────────────

export function CatalogStockCard({
  catalog,
  inventory,
  className,
}: {
  catalog?: DashboardCatalog;
  inventory?: DashboardInventory;
  className?: string;
}) {
  const isLoading = !catalog || !inventory;
  return (
    <section aria-labelledby="dashboard-stock-title" className={className}>
      <Card className="h-full gap-3">
        <CardHeader className="gap-1">
          <CardTitle id="dashboard-stock-title" className="text-base font-semibold">
            <h2>Catalogue & stock</h2>
          </CardTitle>
          <CardDescription>Right now — not affected by the dates</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <MiniStat
              label="Total products"
              value={catalog ? formatCount(catalog.totalProducts) : null}
              tooltip={METRIC_DEFINITIONS.totalProducts}
              hint={<InlineLink href={ROUTES.products}>All products</InlineLink>}
              isLoading={isLoading}
            />
            <MiniStat
              label="Active products"
              value={catalog ? formatCount(catalog.activeProducts) : null}
              tooltip={METRIC_DEFINITIONS.activeProducts}
              hint="On sale"
              isLoading={isLoading}
            />
            <MiniStat
              label="Units on hand"
              value={inventory ? formatCount(inventory.totalUnits) : null}
              tooltip={METRIC_DEFINITIONS.totalUnits}
              hint={inventory ? `${formatCount(inventory.reservedUnits)} reserved for orders` : undefined}
              isLoading={isLoading}
            />
            <MiniStat
              label="Available units"
              value={inventory ? formatCount(inventory.availableUnits) : null}
              tooltip={METRIC_DEFINITIONS.availableUnits}
              hint="Ready to sell"
              isLoading={isLoading}
            />
            <MiniStat
              label="Low-stock items"
              value={inventory ? formatCount(inventory.lowStockSkuCount) : null}
              tooltip={METRIC_DEFINITIONS.lowStockSkuCount}
              hint={<InlineLink href={inventoryHref("low_stock")}>View items</InlineLink>}
              isLoading={isLoading}
            />
            <MiniStat
              label="Out-of-stock items"
              value={inventory ? formatCount(inventory.outOfStockSkuCount) : null}
              tooltip={METRIC_DEFINITIONS.outOfStockSkuCount}
              hint={<InlineLink href={inventoryHref("out_of_stock")}>View items</InlineLink>}
              isLoading={isLoading}
            />
            <MiniStat
              label="Inventory value at cost"
              value={inventory ? formatINR(inventory.valuation) : null}
              tooltip={METRIC_DEFINITIONS.valuation}
              hint={inventory ? `${formatCount(inventory.skuCount)} SKUs in stock list` : undefined}
              isLoading={isLoading}
              className="col-span-2"
            />
          </dl>
        </CardContent>
      </Card>
    </section>
  );
}

// ───────────── Customers ─────────────

export function CustomersCard({
  customers,
  rangeLabel,
  className,
}: {
  customers?: DashboardCustomers;
  rangeLabel?: string;
  className?: string;
}) {
  const isLoading = !customers;
  return (
    <section aria-labelledby="dashboard-customers-title" className={className}>
      <Card className="h-full gap-3">
        <CardHeader className="gap-1">
          <CardTitle id="dashboard-customers-title" className="text-base font-semibold">
            <h2>Customers</h2>
          </CardTitle>
          <CardDescription>
            <InlineLink href={ROUTES.customers}>View customers</InlineLink>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-2 lg:grid-cols-1">
            <MiniStat
              label="Total customers"
              value={customers ? formatCount(customers.total) : null}
              tooltip={METRIC_DEFINITIONS.totalCustomers}
              hint="All time"
              isLoading={isLoading}
            />
            <MiniStat
              label="New customers"
              value={customers ? formatCount(customers.newInRange) : null}
              tooltip={METRIC_DEFINITIONS.newCustomers}
              hint={rangeLabel ?? "In this period"}
              isLoading={isLoading}
            />
          </dl>
        </CardContent>
      </Card>
    </section>
  );
}
