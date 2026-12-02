import type { Metadata } from "next";

import { requireAdminPage } from "@/lib/auth/current-admin";

import { CodSettlementsPage } from "./_components/cod-settlements-page";

export const metadata: Metadata = { title: "COD settlements" };

export default async function CodSettlementsRoute() {
  await requireAdminPage("/admin/orders/cod-settlements");
  return <CodSettlementsPage />;
}
