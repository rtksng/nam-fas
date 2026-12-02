import type { Metadata } from "next";

import { requireAdminPage } from "@/lib/auth/current-admin";

import { CustomersList } from "./_components/customers-list";

export const metadata: Metadata = { title: "Customers" };

/** Customers list (`?search=`, `?sort=`, `?page=` are kept in the URL). */
export default async function CustomersPage() {
  await requireAdminPage("/admin/customers");
  return <CustomersList />;
}
