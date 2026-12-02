import type { Metadata } from "next";

import { requireAdminPage } from "@/lib/auth/current-admin";

import { OrderDetailPage } from "./_components/order-detail-page";
import { isUuidLike } from "./_components/order-detail-rules";
import { OrderNotFound } from "./_components/order-not-found";

export const metadata: Metadata = { title: "Order details" };

/**
 * Order detail: status, items and totals, customer, payments, shipping, invoice, returns and history.
 * Data is loaded in the browser (TanStack Query) so every panel refreshes after each action.
 */
export default async function OrderDetailRoute({ params }: PageProps<"/admin/orders/[id]">) {
  const { id } = await params;
  await requireAdminPage(`/admin/orders/${encodeURIComponent(id)}`);
  if (!isUuidLike(id)) return <OrderNotFound />;
  return <OrderDetailPage orderId={id.toLowerCase()} />;
}
