import type { Metadata } from "next";

import { ROUTES } from "@/config/constants";
import { requireAdminPage } from "@/lib/auth/current-admin";

import { CustomerEmailsPage } from "./_components/customer-emails-page";

export const metadata: Metadata = { title: "Customer emails" };

export default async function CustomerEmailsRoute() {
  await requireAdminPage(ROUTES.emails);
  return <CustomerEmailsPage />;
}
