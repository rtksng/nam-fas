/**
 * Business settings validation (client-safe).
 */
import { z } from "zod";

import { isValidTimeZone } from "@/lib/datetime";
import { postalAddressSchema } from "@/lib/validation/address";
import { gstinSchema, nullableText, optionalPhoneSchema, paiseSchema, requiredText } from "@/lib/validation/common";
import { findStateByCode } from "@/lib/validation/indian-states";

import { PARCEL_LIMITS } from "./parcel";
import { SHOP_RULE_LIMITS } from "./shop-rules";

const nullablePhone = optionalPhoneSchema.nullable().transform((value) => value ?? null);

/** A whole number within a shop rule's limits, with messages that name the rule. */
function wholeNumber(label: string, { min, max }: { min: number; max: number }) {
  return z
    .number({ error: `${label} must be a number.` })
    .int({ error: `${label} must be a whole number.` })
    .min(min, { error: `${label} must be at least ${min}.` })
    .max(max, { error: `${label} can be at most ${max}.` });
}

export const updateSettingsSchema = z
  .object({
    shopName: requiredText(120, "Shop name"),
    logoKey: z.string().trim().max(512).nullable(),
    businessEmail: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .nullable()
      .transform((value) => (value ? value : null))
      .refine((value) => value === null || z.email().safeParse(value).success, {
        error: "Enter a valid email address.",
      }),
    businessPhone: nullablePhone,
    whatsappNumber: nullablePhone,
    businessAddress: postalAddressSchema.nullable(),
    pickupAddress: postalAddressSchema.nullable(),
    gstRegistered: z.boolean(),
    gstin: z
      .string()
      .trim()
      .nullable()
      .transform((value) => (value ? value.toUpperCase() : null))
      .refine((value) => value === null || gstinSchema.safeParse(value).success, {
        error: "Enter a valid 15-character GSTIN.",
      }),
    invoicePrefix: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{1,5}$/, { error: "Invoice prefix must be 1-5 letters or digits." }),
    defaultShippingCharge: paiseSchema({ max: SHOP_RULE_LIMITS.shippingCharge.max, label: "Shipping charge" }),
    defaultLowStockThreshold: z.number().int().min(0).max(100_000),
    timeZone: z.string().trim().refine(isValidTimeZone, { error: "Enter a valid IANA time zone, e.g. Asia/Kolkata." }),
    // Shop rules: the same limits as the database check (shop-rules.ts).
    codEnabled: z.boolean(),
    codFee: paiseSchema({ max: SHOP_RULE_LIMITS.codFee.max, label: "Cash on delivery fee" }),
    freeShippingFrom: paiseSchema({
      max: SHOP_RULE_LIMITS.freeShippingFrom.max,
      label: "Free shipping amount",
    }).nullable(),
    codMaxOrderTotal: paiseSchema({
      min: SHOP_RULE_LIMITS.codMaxOrderTotal.min,
      max: SHOP_RULE_LIMITS.codMaxOrderTotal.max,
      label: "Highest order total for cash on delivery",
    }),
    codMaxOpenOrders: wholeNumber("Open cash on delivery orders", SHOP_RULE_LIMITS.codMaxOpenOrders),
    unpaidHoldMinutes: wholeNumber("Minutes an unpaid order holds stock", SHOP_RULE_LIMITS.unpaidHoldMinutes),
    unpaidMaxOpenOrders: wholeNumber("Unpaid online orders", SHOP_RULE_LIMITS.unpaidMaxOpenOrders),
    fewLeftAt: wholeNumber("“Only a few left” number", SHOP_RULE_LIMITS.fewLeftAt),
    returnWindowDays: wholeNumber("Return window", SHOP_RULE_LIMITS.returnWindowDays),
    autoInvoices: z.boolean(),
    // The usual parcel (parcel.ts): the same limits as the database check.
    parcelWeightGrams: wholeNumber("Parcel weight", PARCEL_LIMITS.parcelWeightGrams),
    parcelLengthCm: wholeNumber("Parcel length", PARCEL_LIMITS.parcelLengthCm),
    parcelWidthCm: wholeNumber("Parcel width", PARCEL_LIMITS.parcelWidthCm),
    parcelHeightCm: wholeNumber("Parcel height", PARCEL_LIMITS.parcelHeightCm),
  })
  .partial()
  .superRefine((value, ctx) => {
    if (value.gstRegistered === true && value.gstin === null) {
      ctx.addIssue({
        code: "custom",
        path: ["gstin"],
        message: "GSTIN is required when the business is GST-registered.",
      });
    }
    if (value.gstin && !findStateByCode(value.gstin.slice(0, 2))) {
      ctx.addIssue({ code: "custom", path: ["gstin"], message: "GSTIN state code is not valid." });
    }
  });

export type UpdateSettingsInput = z.input<typeof updateSettingsSchema>;
export type UpdateSettings = z.output<typeof updateSettingsSchema>;

/** Optional string field helper used by forms (keeps the import surface small). */
export const settingsNotesSchema = nullableText(500);
