import type { Metadata } from "next";

import { ROUTES } from "@/config/constants";
import { toZonedDateOnly } from "@/lib/datetime";
import { requireAdminPage } from "@/lib/auth/current-admin";
import { getSettings } from "@/modules/settings/settings.service";

import { SettingsView } from "./_components/settings-view";

export const metadata: Metadata = { title: "Settings" };

/** Today in the business time zone, by the server clock (invoice number example, time zone offsets). */
async function businessToday(): Promise<string> {
  const { timeZone } = await getSettings();
  return toZonedDateOnly(new Date(), timeZone);
}

export default async function SettingsPage() {
  const admin = await requireAdminPage(ROUTES.settings);
  return <SettingsView adminEmail={admin.email} today={await businessToday()} />;
}
