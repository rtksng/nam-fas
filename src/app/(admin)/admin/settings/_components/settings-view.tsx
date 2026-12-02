"use client";

import { useQuery } from "@tanstack/react-query";

import type { BusinessSettings } from "@/components/providers/settings-provider";
import { ErrorState } from "@/components/shared/error-state";
import { PageHeader } from "@/components/shared/page-header";
import { CardSkeleton } from "@/components/shared/skeletons";
import { apiGet } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";

import { BusinessSettingsForm } from "./business-settings-form";
import { ChangePasswordForm } from "./change-password-form";
import { OnlinePaymentsCard } from "./online-payments-card";
import { TwoFactorCard } from "./two-factor-card";

export interface SettingsViewProps {
  /** The signed-in admin's email (for the password forms and password managers). */
  adminEmail: string;
  /** Today in the business time zone. */
  today: string;
}

/**
 * Settings page: business settings (one form), the password change and two-step sign-in. The settings come from the
 * shared settings query (seeded by the admin layout) and are refreshed when the page opens.
 */
export function SettingsView({ adminEmail, today }: SettingsViewProps) {
  const settings = useQuery({
    queryKey: queryKeys.settings(),
    queryFn: ({ signal }) => apiGet<BusinessSettings>("/settings", undefined, { signal }),
    refetchOnMount: "always",
  });

  return (
    <>
      <PageHeader
        title="Settings"
        description="Your shop details, tax and invoice settings, shop rules such as shipping and cash on delivery, online payments, your password and two-step sign-in."
      />
      <div className="flex w-full max-w-4xl flex-col gap-6">
        {settings.data ? (
          // Re-created whenever the saved settings change (after saving, or when the refresh brings newer
          // values), so the form always starts from what is stored.
          <BusinessSettingsForm key={settings.data.updatedAt ?? "new"} settings={settings.data} today={today} />
        ) : settings.isError ? (
          <ErrorState
            title="The settings could not be loaded"
            error={settings.error}
            onRetry={() => void settings.refetch()}
            retrying={settings.isFetching}
          />
        ) : (
          <div className="flex flex-col gap-6" aria-busy="true">
            <CardSkeleton lines={4} />
            <CardSkeleton lines={6} />
            <CardSkeleton lines={3} />
          </div>
        )}
        <OnlinePaymentsCard />
        <ChangePasswordForm email={adminEmail} />
        <TwoFactorCard email={adminEmail} />
      </div>
    </>
  );
}
