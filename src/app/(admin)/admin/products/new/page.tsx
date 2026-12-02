import type { Metadata } from "next";

import { ROUTES } from "@/config/constants";
import { requireAdminPage } from "@/lib/auth/current-admin";

import { CreateProductPage } from "../_components/create-product-form";

export const metadata: Metadata = { title: "Add product" };

export default async function NewProductPage() {
  await requireAdminPage(ROUTES.productNew);
  return <CreateProductPage />;
}
