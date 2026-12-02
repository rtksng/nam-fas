import type { Metadata } from "next";

import { requireAdminPage } from "@/lib/auth/current-admin";

import { InvoicesPage } from "./_components/invoices-page";

export const metadata: Metadata = { title: "Invoices" };

export default async function InvoicesRoute() {
  await requireAdminPage("/admin/orders/invoices");
  return <InvoicesPage />;
}
