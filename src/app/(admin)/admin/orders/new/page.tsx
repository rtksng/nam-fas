import type { Metadata } from "next";

import { requireAdminPage } from "@/lib/auth/current-admin";

import { CreateOrderPage } from "../_components/create-order-page";

export const metadata: Metadata = { title: "Create order" };

/** Manual order entry. `?customerId=<uuid>` preselects a customer (linked from the customer page). */
export default async function NewOrderPage({ searchParams }: PageProps<"/admin/orders/new">) {
  const { customerId } = await searchParams;
  const initialCustomerId = typeof customerId === "string" && customerId ? customerId.toLowerCase() : undefined;
  await requireAdminPage(
    initialCustomerId ? `/admin/orders/new?customerId=${encodeURIComponent(initialCustomerId)}` : "/admin/orders/new",
  );
  return <CreateOrderPage initialCustomerId={initialCustomerId} />;
}
