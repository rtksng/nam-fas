import type { Metadata } from "next";

import { ROUTES } from "@/config/constants";
import { requireAdminPage } from "@/lib/auth/current-admin";

import { ProductsListPage } from "./_components/products-list";

export const metadata: Metadata = { title: "Products" };

export default async function ProductsPage() {
  await requireAdminPage(ROUTES.products);
  return <ProductsListPage />;
}
