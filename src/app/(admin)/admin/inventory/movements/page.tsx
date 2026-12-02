import type { Metadata } from "next";

import { requireAdminPage } from "@/lib/auth/current-admin";

import { MovementHistory } from "./_components/movement-history";

export const metadata: Metadata = { title: "Movement history" };

/** Inventory → Movement history. Deep links: `?variantId=`, `?productId=`, `?orderId=` (plus `type`, `from`, `to`). */
export default async function MovementHistoryPage() {
  await requireAdminPage("/admin/inventory/movements");
  return <MovementHistory />;
}
