import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ROUTES } from "@/config/constants";
import { requireAdminPage } from "@/lib/auth/current-admin";
import { idSchema } from "@/lib/validation/common";

import { ProductDetailPage } from "../_components/product-detail";

export const metadata: Metadata = { title: "Product details" };

export default async function ProductPage({ params }: PageProps<"/admin/products/[id]">) {
  const { id } = await params;
  const valid = idSchema.safeParse(id).success;
  await requireAdminPage(valid ? `${ROUTES.products}/${id}` : ROUTES.products);
  if (!valid) notFound();
  return <ProductDetailPage productId={id} />;
}
