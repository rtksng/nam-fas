import type { Metadata } from "next";

import { requireAdminPage } from "@/lib/auth/current-admin";

import { StockOverview } from "./_components/stock-overview";

export const metadata: Metadata = { title: "Stock overview" };

/** Inventory → Stock overview. Supports `?search=`, `?stock=`, `?categoryId=` (links from products/dashboard). */
export default async function StockOverviewPage() {
  await requireAdminPage("/admin/inventory");
  return <StockOverview />;
}
