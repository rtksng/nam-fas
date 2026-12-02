/**
 * Customer email rules: on/off settings, retry timing and "no longer worth sending" checks. Pure and
 * client-safe; unit-tested in tests/unit/notifications-rules.test.ts.
 */
import type { OrderStatus, ShipmentStatus } from "@/generated/prisma/enums";

import { CUSTOMER_EMAIL_TYPES, type CustomerEmailType, EMAIL_TYPE_INFO, type EmailType } from "./notifications.types";

/** Attempts before an email is marked FAILED (the first try plus retries). */
export const MAX_EMAIL_ATTEMPTS = 4;

/** Wait before retry n (after attempt n failed): 1 minute, 5 minutes, 30 minutes. */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000] as const;

/** A claimed email whose sender died is taken over after this long. */
export const EMAIL_CLAIM_LEASE_MS = 5 * 60_000;

/**
 * The sender's own limits on customers' sign-in code emails, on top of the shop app's (CODE_LIMITS:
 * 10 a day to one address, 60 an hour and 300 a day for the whole shop). Those count in fixed windows,
 * so twice as many can pass in any hour or day that straddles two; these are exactly that, never less.
 * Codes leave through the shop's own mail account: even a shop app that was tampered with cannot send
 * more than this (the extra ones are held back, and the owner is told).
 */
export const CODE_EMAIL_SEND_LIMITS = { perRecipientPerDay: 20, allPerHour: 120, allPerDay: 600 } as const;

/** When to try again after `attempts` failed attempts, or null when the email should be marked FAILED. */
export function nextRetryDelayMs(attempts: number): number | null {
  if (attempts >= MAX_EMAIL_ATTEMPTS) return null;
  return RETRY_DELAYS_MS[Math.min(Math.max(attempts, 1), RETRY_DELAYS_MS.length) - 1] ?? null;
}

export function isCustomerEmailType(value: string): value is CustomerEmailType {
  return (CUSTOMER_EMAIL_TYPES as readonly string[]).includes(value);
}

/** The owner's on/off overrides from business settings (invalid entries are ignored). */
export function parseEmailToggles(raw: unknown): Partial<Record<CustomerEmailType, boolean>> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const toggles: Partial<Record<CustomerEmailType, boolean>> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (isCustomerEmailType(key) && typeof value === "boolean") toggles[key] = value;
  }
  return toggles;
}

/** True when this kind of email should be sent (the owner's choice, else the default). */
export function isEmailTypeEnabled(type: CustomerEmailType, raw: unknown): boolean {
  return parseEmailToggles(raw)[type] ?? EMAIL_TYPE_INFO[type].defaultEnabled;
}

/** One automatic email per event: the key that makes a second "confirmed" email impossible. */
export function emailDedupeKey(type: CustomerEmailType, ...ids: (string | number)[]): string {
  return [type, ...ids].join(":");
}

export interface EmailFreshnessInput {
  type: EmailType;
  orderStatus: OrderStatus | null;
  /** Status of the shipment the email is about (out for delivery / delivery failed). */
  shipmentStatus: ShipmentStatus | null;
}

/**
 * Why a waiting email should no longer be sent, or null. Emails normally leave within seconds; this
 * matters when one waited (retries) or when two happen at once, e.g. a manual "Delivered" update moves
 * the order through Shipped and Delivered together: the customer gets "Delivered", not both.
 */
export function supersededReason(input: EmailFreshnessInput): string | null {
  const { type, orderStatus, shipmentStatus } = input;
  switch (type) {
    case "ORDER_RECEIVED":
      return orderStatus === "PENDING" ? null : "The order moved on before this email was sent.";
    case "ORDER_CONFIRMED":
      return orderStatus === "CANCELLED" ? "The order was cancelled before this email was sent." : null;
    case "ORDER_PACKED":
      return orderStatus === "PACKED" ? null : "The order moved on before this email was sent.";
    case "ORDER_SHIPPED":
      return orderStatus === "SHIPPED" ? null : "The order moved on before this email was sent.";
    case "OUT_FOR_DELIVERY":
    case "DELIVERY_FAILED":
      return shipmentStatus === "OUT_FOR_DELIVERY" || shipmentStatus === "DELIVERY_FAILED"
        ? null
        : "The parcel's status changed before this email was sent.";
    default:
      return null;
  }
}
