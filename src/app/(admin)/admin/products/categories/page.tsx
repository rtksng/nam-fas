import type { Metadata } from "next";

import { ROUTES } from "@/config/constants";
import { requireAdminPage } from "@/lib/auth/current-admin";

import { CategoriesListPage } from "./_components/categories-list";

export const metadata: Metadata = { title: "Categories" };

export default async function CategoriesPage() {
  await requireAdminPage(ROUTES.categories);
  return <CategoriesListPage />;
}
