"use client";

import { PackageCheck, PackagePlus, ShoppingBag, Trophy } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { DateTimeText } from "@/components/shared/date-time-text";
import { EmptyState } from "@/components/shared/empty-state";
import { Money } from "@/components/shared/money";
import { TableSkeleton } from "@/components/shared/skeletons";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ROUTES } from "@/config/constants";
import { cn } from "@/lib/utils";
import type {
  DashboardBestSeller,
  DashboardLowStockItem,
  DashboardRecentOrder,
} from "@/modules/dashboard/dashboard.types";

import { barPercent } from "./dashboard-figures";
import { adjustStockHref, lowestStockFirstHref, orderHref, productHref } from "./dashboard-range";
import { formatCount, InfoTip } from "./dashboard-ui";
import { METRIC_DEFINITIONS } from "./metric-definitions";

const LINK_CLASS =
  "rounded-sm font-medium text-foreground underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none";

function PanelTitle({ id, title, tooltip }: { id: string; title: string; tooltip?: string }) {
  return (
    <CardTitle id={id} className="flex items-center gap-1.5 text-base font-semibold">
      <h2>{title}</h2>
      {tooltip ? <InfoTip label={title.toLowerCase()}>{tooltip}</InfoTip> : null}
    </CardTitle>
  );
}

// ───────────── Recent orders ─────────────

export function RecentOrdersCard({
  orders,
  className,
}: {
  orders: DashboardRecentOrder[] | undefined;
  className?: string;
}) {
  const router = useRouter();
  return (
    <section aria-labelledby="dashboard-recent-title" className={className}>
      <Card className="h-full gap-3">
        <CardHeader>
          <PanelTitle id="dashboard-recent-title" title="Recent orders" tooltip={METRIC_DEFINITIONS.recentOrders} />
          <CardDescription>Latest orders, whatever the date range</CardDescription>
          <CardAction>
            <Button variant="outline" size="sm" asChild>
              <Link href={ROUTES.orders}>View all</Link>
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="px-0">
          {!orders ? (
            <TableSkeleton rows={5} columns={4} className="rounded-none border-x-0 border-b-0" />
          ) : orders.length === 0 ? (
            <EmptyState
              bordered={false}
              icon={ShoppingBag}
              title="No orders yet"
              description="Orders you record will appear here."
              action={
                <Button size="sm" asChild>
                  <Link href={ROUTES.orderNew}>Create an order</Link>
                </Button>
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="col" className="pl-4">
                    Order
                  </TableHead>
                  <TableHead scope="col" className="hidden md:table-cell">
                    Placed
                  </TableHead>
                  <TableHead scope="col">Status</TableHead>
                  <TableHead scope="col" className="hidden sm:table-cell">
                    Payment
                  </TableHead>
                  <TableHead scope="col" className="pr-4 text-right">
                    Total
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {orders.map((order) => (
                  <TableRow
                    key={order.id}
                    className="cursor-pointer"
                    onClick={(event) => {
                      // The order number is the real link (keyboard, middle-click); the row is a bigger target.
                      if ((event.target as HTMLElement).closest("a, button")) return;
                      router.push(orderHref(order.id));
                    }}
                  >
                    <TableCell className="pl-4">
                      <div className="flex min-w-0 flex-col">
                        <Link href={orderHref(order.id)} className={cn(LINK_CLASS, "w-fit")}>
                          {order.orderNumber}
                        </Link>
                        <span className="max-w-48 truncate text-xs text-muted-foreground">{order.customerName}</span>
                      </div>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground md:table-cell">
                      <DateTimeText value={order.placedAt} />
                    </TableCell>
                    <TableCell>
                      <StatusBadge kind="order" status={order.status} />
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <StatusBadge kind="payment" status={order.paymentStatus} />
                    </TableCell>
                    <TableCell className="pr-4 text-right font-medium">
                      <Money value={order.grandTotal} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

// ───────────── Best sellers ─────────────

export function BestSellersCard({
  sellers,
  rangeLabel,
  className,
}: {
  sellers: DashboardBestSeller[] | undefined;
  rangeLabel?: string;
  className?: string;
}) {
  const topUnits = sellers?.[0]?.units ?? 0;
  return (
    <section aria-labelledby="dashboard-best-title" className={className}>
      <Card className="h-full gap-3">
        <CardHeader className="gap-1">
          <PanelTitle id="dashboard-best-title" title="Best sellers" tooltip={METRIC_DEFINITIONS.bestSellers} />
          <CardDescription>{rangeLabel ? `Units sold ${rangeLabel}` : "Units sold in this period"}</CardDescription>
        </CardHeader>
        <CardContent>
          {!sellers ? (
            <div role="status" aria-label="Loading" className="flex flex-col gap-4">
              {Array.from({ length: 5 }, (_, index) => (
                <div key={index} className="flex flex-col gap-1.5">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-2 w-full" />
                </div>
              ))}
            </div>
          ) : sellers.length === 0 ? (
            <EmptyState
              bordered={false}
              icon={Trophy}
              title="No sales in this period"
              description="Your top products by units sold will be listed here."
              className="py-6"
            />
          ) : (
            <ol className="flex flex-col gap-3.5">
              {sellers.map((seller, index) => (
                <li key={seller.productId} className="flex flex-col gap-1.5">
                  <div className="flex items-baseline gap-2 text-sm">
                    <span aria-hidden="true" className="w-4 shrink-0 text-xs text-muted-foreground tabular-nums">
                      {index + 1}
                    </span>
                    <Link href={productHref(seller.productId)} className={cn(LINK_CLASS, "min-w-0 flex-1 truncate")}>
                      {seller.productName}
                    </Link>
                    <Money value={seller.revenue} className="shrink-0 text-xs text-muted-foreground" />
                  </div>
                  <div className="flex items-center gap-2 pl-6">
                    <span aria-hidden="true" className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                      <span
                        className="block h-full rounded-full bg-(--chart-1)"
                        style={{ width: `${barPercent(seller.units, topUnits)}%` }}
                      />
                    </span>
                    <span className="w-16 shrink-0 text-right text-xs font-medium text-foreground tabular-nums">
                      {formatCount(seller.units)} {seller.units === 1 ? "unit" : "units"}
                    </span>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

// ───────────── Low-stock alerts ─────────────

export function LowStockCard({
  items,
  skuCount,
  className,
}: {
  items: DashboardLowStockItem[] | undefined;
  /** SKUs in stock scope; 0 means no stock has been set up yet. */
  skuCount: number | undefined;
  className?: string;
}) {
  return (
    <section aria-labelledby="dashboard-low-stock-title" className={className}>
      <Card className="h-full gap-3">
        <CardHeader>
          <PanelTitle id="dashboard-low-stock-title" title="Low-stock alerts" tooltip={METRIC_DEFINITIONS.lowStock} />
          <CardDescription>Items to restock soon, lowest first</CardDescription>
          <CardAction>
            <Button variant="outline" size="sm" asChild>
              <Link href={lowestStockFirstHref()}>View all</Link>
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="px-0">
          {!items ? (
            <TableSkeleton rows={5} columns={4} className="rounded-none border-x-0 border-b-0" />
          ) : items.length === 0 ? (
            skuCount === 0 ? (
              <EmptyState
                bordered={false}
                icon={PackagePlus}
                title="No stock to watch yet"
                description="Add products with their stock and we'll warn you here when they run low."
                action={
                  <Button size="sm" asChild>
                    <Link href={ROUTES.productNew}>Add a product</Link>
                  </Button>
                }
              />
            ) : (
              <EmptyState
                bordered={false}
                icon={PackageCheck}
                title="Stock levels look good"
                description="No item is at or below its low-stock threshold."
              />
            )
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="col" className="pl-4">
                    Item
                  </TableHead>
                  <TableHead scope="col" className="hidden sm:table-cell">
                    SKU
                  </TableHead>
                  <TableHead scope="col" className="text-right">
                    <span className="sm:hidden">Available</span>
                    <span className="hidden sm:inline">Available / threshold</span>
                  </TableHead>
                  <TableHead scope="col" className="pr-4 text-right">
                    <span className="sr-only">Action</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => {
                  const itemName = item.variantName ? `${item.productName} — ${item.variantName}` : item.productName;
                  return (
                    <TableRow key={item.variantId}>
                      <TableCell className="w-full max-w-0 pl-4">
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <Link
                            href={productHref(item.productId)}
                            className={cn(LINK_CLASS, "line-clamp-2 w-fit max-w-full break-words whitespace-normal")}
                          >
                            {item.productName}
                          </Link>
                          <span className="truncate text-xs text-muted-foreground">
                            {item.variantName}
                            {item.variantName ? <span className="sm:hidden"> · </span> : null}
                            <span className="font-mono sm:hidden">{item.sku}</span>
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="hidden font-mono text-xs sm:table-cell">{item.sku}</TableCell>
                      <TableCell className="text-right">
                        <div className="flex flex-col items-end gap-1">
                          <span className="text-sm font-semibold text-foreground tabular-nums">
                            {formatCount(item.available)}
                            <span className="font-normal text-muted-foreground"> / {formatCount(item.threshold)}</span>
                            <span className="sr-only"> available, low-stock threshold {item.threshold}</span>
                          </span>
                          <StatusBadge kind="stock" status={item.available === 0 ? "out_of_stock" : "low_stock"} />
                        </div>
                      </TableCell>
                      <TableCell className="pr-4 text-right">
                        <Button variant="outline" size="sm" asChild>
                          <Link href={adjustStockHref(item.variantId)}>
                            Adjust<span className="sr-only"> stock of {itemName}</span>
                          </Link>
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
