import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { requireAdminPage } from "@/lib/auth/current-admin";
import { idSchema } from "@/lib/validation/common";

import { EditOrderPage } from "../../_components/edit-order-page";

export const metadata: Metadata = { title: "Edit order" };

/** Edit a pending order (items, discount, shipping, addresses, details); later statuses get an explanation. */
export default async function EditOrderRoute({ params }: PageProps<"/admin/orders/[id]/edit">) {
  const { id } = await params;
  await requireAdminPage(`/admin/orders/${id}/edit`);
  const orderId = id.toLowerCase();
  if (!idSchema.safeParse(orderId).success) notFound();
  return <EditOrderPage orderId={orderId} />;
}
