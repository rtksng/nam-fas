import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { requireAdminPage } from "@/lib/auth/current-admin";
import { idSchema } from "@/lib/validation/common";

import { CustomerDetail } from "./_components/customer-detail";

export const metadata: Metadata = { title: "Customer details" };

/** Customer profile, stats, addresses and order history. */
export default async function CustomerDetailPage({ params }: PageProps<"/admin/customers/[id]">) {
  const { id } = await params;
  await requireAdminPage(`/admin/customers/${encodeURIComponent(id)}`);
  if (!idSchema.safeParse(id).success) notFound();
  // Keyed by id: moving to another customer (e.g. from a duplicate warning) starts with fresh state.
  return <CustomerDetail key={id} customerId={id} />;
}
