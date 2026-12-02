import type { Metadata } from "next";

import { ROUTES } from "@/config/constants";
import { toZonedDateOnly } from "@/lib/datetime";
import { requireAdminPage } from "@/lib/auth/current-admin";
import { getSettings } from "@/modules/settings/settings.service";

import { DashboardView } from "./_components/dashboard-view";

export const metadata: Metadata = { title: "Dashboard" };

/** Today in the business time zone, by the server clock (the date presets are relative to it). */
async function businessToday(): Promise<string> {
  const { timeZone } = await getSettings();
  return toZonedDateOnly(new Date(), timeZone);
}

export default async function DashboardPage() {
  await requireAdminPage(ROUTES.dashboard);
  return <DashboardView today={await businessToday()} />;
}
