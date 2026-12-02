import type { Metadata } from "next";

import { requireAdminPage } from "@/lib/auth/current-admin";

import { StockAdjustments } from "./_components/stock-adjustments";

export const metadata: Metadata = { title: "Stock adjustments" };

/** Inventory → Stock adjustments. `?variantId=` preselects an item. */
export default async function StockAdjustmentsPage() {
  await requireAdminPage("/admin/inventory/adjustments");
  return <StockAdjustments />;
}
