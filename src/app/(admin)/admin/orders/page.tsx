import type { Metadata } from "next";

import { requireAdminPage } from "@/lib/auth/current-admin";

import { OrdersListPage } from "./_components/orders-list-page";

export const metadata: Metadata = { title: "Orders" };

export default async function OrdersPage() {
  await requireAdminPage("/admin/orders");
  return <OrdersListPage />;
}
