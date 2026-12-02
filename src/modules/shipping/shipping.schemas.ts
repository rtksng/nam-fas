/**
 * Shipping input validation (client-safe).
 */
import { z } from "zod";

import { MONEY_LIMITS } from "@/config/constants";
import {
  dateOnlySchema,
  idSchema,
  indianPincodeSchema,
  isoDateTimeSchema,
  optionalText,
  paiseSchema,
} from "@/lib/validation/common";

export const shippingProviderSchema = z.enum(["MANUAL", "DELHIVERY"]);
export const shipmentPaymentModeSchema = z.enum(["PREPAID", "COD"]);

const dimension = (label: string, max: number) =>
  z
    .number({ error: `${label} is required.` })
    .int({ error: `${label} must be a whole number.` })
    .min(1, { error: `${label} must be at least 1.` })
    .max(max, { error: `${label} is too large.` });

const awbSchema = z
  .string()
  .trim()
  .min(4, { error: "AWB / tracking number looks too short." })
  .max(64)
  .regex(/^[A-Za-z0-9-]+$/, { error: "AWB may contain only letters, digits and hyphens." });

const trackingUrlSchema = z
  .url({ error: "Enter a valid tracking URL (https://…)." })
  .max(500)
  .refine((value) => /^https?:\/\//i.test(value), { error: "Tracking URL must start with http:// or https://." });

export const createShipmentSchema = z
  .object({
    orderId: idSchema,
    provider: shippingProviderSchema,
    courierName: optionalText(80),
    awbNumber: awbSchema.optional(),
    trackingUrl: trackingUrlSchema.optional(),
    weightGrams: dimension("Weight (grams)", 50_000),
    lengthCm: dimension("Length (cm)", 300),
    widthCm: dimension("Width (cm)", 300),
    heightCm: dimension("Height (cm)", 300),
    actualCourierCost: paiseSchema({ max: MONEY_LIMITS.maxShippingCharge, label: "Courier cost" }).optional(),
    estimatedDeliveryDate: dateOnlySchema.optional(),
    deliveryNotes: optionalText(2000),
  })
  .superRefine((value, ctx) => {
    if (value.provider === "MANUAL" && !value.courierName) {
      ctx.addIssue({
        code: "custom",
        path: ["courierName"],
        message: "Enter the courier name (e.g. DTDC, India Post, Hand delivery).",
      });
    }
    if (value.provider !== "MANUAL" && (value.awbNumber || value.trackingUrl)) {
      ctx.addIssue({
        code: "custom",
        path: ["awbNumber"],
        message: "The AWB is assigned by the courier for API bookings.",
      });
    }
  });
export type CreateShipmentInput = z.input<typeof createShipmentSchema>;
export type CreateShipment = z.output<typeof createShipmentSchema>;

export const updateShipmentSchema = z
  .object({
    courierName: z.string().trim().min(1).max(80),
    awbNumber: awbSchema.nullable(),
    trackingUrl: trackingUrlSchema.nullable(),
    actualCourierCost: paiseSchema({ max: MONEY_LIMITS.maxShippingCharge, label: "Courier cost" }).nullable(),
    rtoCharges: paiseSchema({ max: MONEY_LIMITS.maxShippingCharge, label: "RTO charges" }).nullable(),
    estimatedDeliveryDate: dateOnlySchema.nullable(),
    deliveryNotes: z.string().trim().max(2000).nullable(),
    weightGrams: dimension("Weight (grams)", 50_000),
    lengthCm: dimension("Length (cm)", 300),
    widthCm: dimension("Width (cm)", 300),
    heightCm: dimension("Height (cm)", 300),
  })
  .partial();
export type UpdateShipmentInput = z.input<typeof updateShipmentSchema>;
export type UpdateShipment = z.output<typeof updateShipmentSchema>;

/** Statuses the admin may record manually (BOOKED comes from adding an AWB; CANCELLED via cancel). */
export const MANUAL_EVENT_STATUSES = [
  "READY_FOR_PICKUP",
  "PICKED_UP",
  "IN_TRANSIT",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "DELIVERY_FAILED",
  "RTO_INITIATED",
  "RTO_IN_TRANSIT",
  "RTO_DELIVERED",
] as const;

export const manualShipmentEventSchema = z.object({
  status: z.enum(MANUAL_EVENT_STATUSES),
  occurredAt: isoDateTimeSchema.optional(),
  description: optionalText(500),
  location: optionalText(200),
  /** COD actually collected by the courier (defaults to the shipment's COD amount). */
  codCollectedAmount: paiseSchema({ min: 1, label: "COD collected" }).optional(),
});
export type ManualShipmentEventInput = z.input<typeof manualShipmentEventSchema>;
export type ManualShipmentEvent = z.output<typeof manualShipmentEventSchema>;

export const cancelShipmentSchema = z.object({
  reason: z.string().trim().min(3, { error: "Enter a reason (at least 3 characters)." }).max(500),
});

export const schedulePickupSchema = z.object({
  pickupDate: dateOnlySchema,
  pickupTime: z
    .string()
    .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, { error: "Use HH:MM (24-hour)." })
    .default("11:00"),
});
export type SchedulePickupInput = z.input<typeof schedulePickupSchema>;

export const serviceabilityQuerySchema = z.object({
  provider: shippingProviderSchema,
  pincode: indianPincodeSchema,
  paymentMode: shipmentPaymentModeSchema.default("PREPAID"),
});

export const shipmentsForOrderQuerySchema = z.object({ orderId: idSchema });
