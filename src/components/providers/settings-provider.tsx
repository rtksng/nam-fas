"use client";

import { useQuery } from "@tanstack/react-query";
import * as React from "react";

import { DEFAULT_TIME_ZONE } from "@/config/constants";
import { apiGet } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import type { BusinessSettingsDto } from "@/modules/settings/settings.service";
import { DEFAULT_PARCEL } from "@/modules/settings/parcel";
import { DEFAULT_SHOP_RULES } from "@/modules/settings/shop-rules";

const { shippingCharge: defaultShippingCharge, ...defaultRules } = DEFAULT_SHOP_RULES;

/** Business settings as returned by `GET /api/v1/settings` (no secrets). */
export type BusinessSettings = BusinessSettingsDto;

/** Used outside the admin shell (e.g. the login page) and as a safe fallback. */
export const DEFAULT_BUSINESS_SETTINGS: BusinessSettings = {
  shopName: "My Saree Shop",
  logoKey: null,
  logoUrl: null,
  businessEmail: null,
  businessPhone: null,
  whatsappNumber: null,
  businessAddress: null,
  pickupAddress: null,
  gstRegistered: false,
  gstin: null,
  invoicePrefix: "INV",
  currency: "INR",
  defaultShippingCharge,
  defaultLowStockThreshold: 5,
  timeZone: DEFAULT_TIME_ZONE,
  ...defaultRules,
  ...DEFAULT_PARCEL,
  updatedAt: null,
};

const SettingsContext = React.createContext<BusinessSettings | null>(null);

/**
 * Provides the business settings to the admin UI. Seeded with the server-rendered settings and kept in
 * the TanStack Query cache under `queryKeys.settings()`: after saving settings, call
 * `queryClient.setQueryData(queryKeys.settings(), updated)` (or invalidate the key) and the sidebar,
 * date formatting, etc. update immediately.
 */
export function SettingsProvider({
  initialSettings,
  children,
}: {
  initialSettings: BusinessSettings;
  children: React.ReactNode;
}) {
  const { data } = useQuery({
    queryKey: queryKeys.settings(),
    queryFn: ({ signal }) => apiGet<BusinessSettings>("/settings", undefined, { signal }),
    initialData: initialSettings,
    staleTime: 5 * 60_000,
  });
  return <SettingsContext.Provider value={data}>{children}</SettingsContext.Provider>;
}

/**
 * Current business settings: shopName, logoUrl, timeZone, currency, gstRegistered,
 * defaultShippingCharge, defaultLowStockThreshold, invoicePrefix, … Falls back to defaults outside
 * the admin shell.
 */
export function useBusinessSettings(): BusinessSettings {
  return React.useContext(SettingsContext) ?? DEFAULT_BUSINESS_SETTINGS;
}
