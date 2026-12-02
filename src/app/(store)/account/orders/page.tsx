import { ChevronRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";

import { AccountNav } from "@/components/store/account/account-nav";
import { OrderStatusBadge } from "@/components/store/orders/order-status-badge";
import { PageContainer } from "@/components/store/section-heading";
import { Button } from "@/components/ui/button";
import { requireCustomerPage } from "@/lib/store/customer-page";
import { formatPrice, formatShopDate } from "@/lib/store/format";
import { listMyOrders } from "@/modules/checkout/customer-orders.service";

export const metadata: Metadata = { title: "My orders", robots: { index: false, follow: false } };

/** The signed-in customer's orders, newest first (website and WhatsApp orders alike). */
export default async function MyOrdersPage({ searchParams }: PageProps<"/account/orders">) {
  await connection();
  const customer = await requireCustomerPage("/account/orders");
  const pageParam = (await searchParams).page;
  const requested = Number(Array.isArray(pageParam) ? pageParam[0] : pageParam);
  const page = Number.isInteger(requested) && requested >= 1 && requested <= 500 ? requested : 1;
  const { data: orders, meta } = await listMyOrders(customer, page);

  return (
    <PageContainer className="flex max-w-4xl flex-col gap-6 py-10">
      <h1 className="text-4xl sm:text-5xl">My account</h1>
      <AccountNav current="orders" />
      {orders.length === 0 ? (
        <div className="flex flex-col items-center gap-4 rounded-3xl border border-dashed px-6 py-16 text-center">
          <p className="font-heading text-3xl text-store-ink">No orders yet</p>
          <p className="max-w-sm text-sm text-muted-foreground">
            When you order, you can follow it here, step by step.
          </p>
          <Button asChild size="lg" className="h-12 px-7 text-sm tracking-[0.04em]">
            <Link href="/sarees">Browse sarees</Link>
          </Button>
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {orders.map((order) => (
            <li key={order.id}>
              <Link
                href={`/account/orders/${order.id}`}
                className="group flex items-center gap-4 rounded-2xl border bg-card p-4 transition-colors hover:border-foreground/30 sm:p-5"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-semibold">{order.orderNumber}</span>
                    <OrderStatusBadge status={order.status} />
                  </div>
                  <p className="text-sm">
                    {order.firstItemName}
                    {order.moreItems > 0 ? (
                      <span className="text-muted-foreground"> and {order.moreItems} more</span>
                    ) : null}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatShopDate(order.placedAt)} · {order.itemCount} {order.itemCount === 1 ? "item" : "items"} ·{" "}
                    {order.paymentMode === "COD" ? "Cash on delivery" : "Online payment"}
                  </p>
                </div>
                <span className="shrink-0 font-semibold tabular-nums">{formatPrice(order.total)}</span>
                <ChevronRight
                  className="size-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
                  aria-hidden="true"
                />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {meta.totalPages > 1 ? (
        <nav aria-label="Pages" className="flex items-center justify-between text-sm">
          {page > 1 ? (
            <Link
              href={`/account/orders?page=${page - 1}`}
              className="text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
            >
              ← Newer orders
            </Link>
          ) : (
            <span />
          )}
          <span className="text-muted-foreground">
            Page {page} of {meta.totalPages}
          </span>
          {page < meta.totalPages ? (
            <Link
              href={`/account/orders?page=${page + 1}`}
              className="text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
            >
              Older orders →
            </Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </PageContainer>
  );
}
