/**
 * Business settings form model (pure, client-safe):
 * - the editable form values (strings for text inputs, numbers for the numeric inputs);
 * - `settingsFormSchema`: validates them with the API's own field rules (`updateSettingsSchema`) plus the
 *   form-only rules (an empty address means "no address", the pickup address can follow the business
 *   address, the GSTIN is only kept while the business is GST-registered);
 * - `buildSettingsPatch`: the PATCH /settings body with only the fields that changed.
 */
import { z } from "zod";

import { emptyPostalAddress } from "@/components/forms/address-fieldset";
import { financialYear } from "@/lib/datetime";
import { type PostalAddress, postalAddressSchema } from "@/lib/validation/address";
import { findStateByCode, findStateByName } from "@/lib/validation/indian-states";
import { formatPhone } from "@/lib/validation/phone";
import { formatInvoiceNumber } from "@/modules/invoices/invoices.rules";
import { type UpdateSettingsInput, updateSettingsSchema } from "@/modules/settings/settings.schemas";
import type { BusinessSettingsDto } from "@/modules/settings/settings.service";
import { DEFAULT_SHOP_RULES } from "@/modules/settings/shop-rules";

export type PostalAddressFormValues = ReturnType<typeof emptyPostalAddress>;

/** Validated, normalised values (API shapes). */
export interface SettingsFormOutput {
  shopName: string;
  logoKey: string | null;
  businessEmail: string | null;
  businessPhone: string | null;
  whatsappNumber: string | null;
  businessAddress: PostalAddress | null;
  pickupSameAsBusiness: boolean;
  /** null when it follows the business address or was left empty. */
  pickupAddress: PostalAddress | null;
  gstRegistered: boolean;
  /** null unless the business is GST-registered. */
  gstin: string | null;
  invoicePrefix: string;
  defaultShippingCharge: number;
  defaultLowStockThreshold: number;
  timeZone: string;
  // Shop rules
  codEnabled: boolean;
  codFee: number;
  /** null = no free shipping. */
  freeShippingFrom: number | null;
  codMaxOrderTotal: number;
  codMaxOpenOrders: number;
  unpaidHoldMinutes: number;
  unpaidMaxOpenOrders: number;
  fewLeftAt: number;
  returnWindowDays: number;
  autoInvoices: boolean;
  // The usual parcel for one saree
  parcelWeightGrams: number;
  parcelLengthCm: number;
  parcelWidthCm: number;
  parcelHeightCm: number;
}

export const LOW_STOCK_THRESHOLD_MAX = 100_000;

const apiFields = updateSettingsSchema.shape;

const addressValuesSchema = z.object({
  line1: z.string(),
  line2: z.string(),
  landmark: z.string(),
  city: z.string(),
  state: z.string(),
  pincode: z.string(),
  country: z.string(),
});

/** Whatever a numeric input can hold: a number, NaN (invalid text) or nothing. */
const numericValueSchema = z.number().or(z.nan()).nullish();

const lowStockThresholdSchema = z
  .number()
  .int({ error: "Enter a whole number, for example 5." })
  .min(0, { error: "The threshold cannot be negative." })
  .max(LOW_STOCK_THRESHOLD_MAX, { error: "Enter a number up to 1,00,000." });

/** The shared address schema's country rule has no message of its own (Zod's default is technical). */
const COUNTRY_MESSAGE = "Enter the country, for example India.";

/** True when none of the address lines has been filled in (the country alone does not count). */
export function isBlankAddress(address: PostalAddressFormValues): boolean {
  return [address.line1, address.line2, address.landmark, address.city, address.state, address.pincode].every(
    (value) => !value.trim(),
  );
}

export const settingsFormSchema = z
  .object({
    shopName: z.string(),
    logoKey: z.string().nullable(),
    businessEmail: z.string(),
    businessPhone: z.string(),
    whatsappNumber: z.string(),
    businessAddress: addressValuesSchema,
    pickupSameAsBusiness: z.boolean(),
    pickupAddress: addressValuesSchema,
    gstRegistered: z.boolean(),
    gstin: z.string(),
    invoicePrefix: z.string(),
    defaultShippingCharge: numericValueSchema,
    defaultLowStockThreshold: numericValueSchema,
    timeZone: z.string(),
    codEnabled: z.boolean(),
    codFee: numericValueSchema,
    /** The "free shipping for bigger orders" switch; off = freeShippingFrom is null. */
    freeShippingEnabled: z.boolean(),
    freeShippingFrom: numericValueSchema,
    codMaxOrderTotal: numericValueSchema,
    codMaxOpenOrders: numericValueSchema,
    unpaidHoldMinutes: numericValueSchema,
    unpaidMaxOpenOrders: numericValueSchema,
    fewLeftAt: numericValueSchema,
    returnWindowDays: numericValueSchema,
    autoInvoices: z.boolean(),
    parcelWeightGrams: numericValueSchema,
    parcelLengthCm: numericValueSchema,
    parcelWidthCm: numericValueSchema,
    parcelHeightCm: numericValueSchema,
  })
  .transform((values, ctx): SettingsFormOutput => {
    let valid = true;
    const fail = (path: (string | number)[], message: string) => {
      valid = false;
      ctx.addIssue({ code: "custom", path, message });
    };
    /** Runs one API field rule and reports its issues under the form path. */
    function check<T>(path: string, schema: z.ZodType<T>, input: unknown): T | undefined {
      const result = schema.safeParse(input);
      if (result.success) return result.data;
      for (const issue of result.error.issues) fail([path, ...issue.path.map((key) => String(key))], issue.message);
      return undefined;
    }
    /** A money input (paise): empty and invalid text get their own messages, then the API rule. */
    function amount(path: string, input: number | null | undefined, schema: z.ZodType<number>, emptyMessage: string) {
      if (input === null || input === undefined) return (fail([path], emptyMessage), 0);
      if (Number.isNaN(input)) return (fail([path], "Enter a valid amount in rupees, for example 99 or 99.50."), 0);
      return check(path, schema, input) ?? 0;
    }
    /** A whole-number input, likewise. */
    function count(path: string, input: number | null | undefined, schema: z.ZodType<number>, emptyMessage: string) {
      if (input === null || input === undefined) return (fail([path], emptyMessage), 0);
      if (Number.isNaN(input)) return (fail([path], "Enter a whole number."), 0);
      return check(path, schema, input) ?? 0;
    }
    function address(path: "businessAddress" | "pickupAddress", input: PostalAddressFormValues): PostalAddress | null {
      if (isBlankAddress(input)) return null;
      const result = postalAddressSchema.safeParse(input);
      if (result.success) return result.data;
      for (const issue of result.error.issues) {
        const keys = issue.path.map((key) => String(key));
        fail([path, ...keys], keys[0] === "country" ? COUNTRY_MESSAGE : issue.message);
      }
      return null;
    }

    const shopName = check("shopName", apiFields.shopName.unwrap(), values.shopName) ?? "";
    const businessEmail = check("businessEmail", apiFields.businessEmail.unwrap(), values.businessEmail) ?? null;
    const businessPhone = check("businessPhone", apiFields.businessPhone.unwrap(), values.businessPhone) ?? null;
    const whatsappNumber = check("whatsappNumber", apiFields.whatsappNumber.unwrap(), values.whatsappNumber) ?? null;
    const businessAddress = address("businessAddress", values.businessAddress);
    const pickupAddress = values.pickupSameAsBusiness ? null : address("pickupAddress", values.pickupAddress);

    // Required while GST-registered; kept (and checked) when registration is off, for the tax invoices of
    // orders placed while registered.
    let gstin: string | null = null;
    const gstinText = values.gstin.trim().toUpperCase();
    if (!gstinText) {
      if (values.gstRegistered) fail(["gstin"], "GSTIN is required when the business is GST-registered.");
    } else {
      const parsed = check("gstin", apiFields.gstin.unwrap(), gstinText);
      if (parsed && !findStateByCode(parsed.slice(0, 2))) fail(["gstin"], "GSTIN state code is not valid.");
      else gstin = parsed ?? null;
    }

    const invoicePrefix = check("invoicePrefix", apiFields.invoicePrefix.unwrap(), values.invoicePrefix) ?? "";

    let defaultShippingCharge = 0;
    const shipping = values.defaultShippingCharge;
    if (shipping === null || shipping === undefined) {
      fail(["defaultShippingCharge"], "Enter the shipping charge (0 for free shipping).");
    } else if (Number.isNaN(shipping)) {
      fail(["defaultShippingCharge"], "Enter a valid amount in rupees, for example 99 or 99.50.");
    } else {
      defaultShippingCharge = check("defaultShippingCharge", apiFields.defaultShippingCharge.unwrap(), shipping) ?? 0;
    }

    let defaultLowStockThreshold = 0;
    const threshold = values.defaultLowStockThreshold;
    if (threshold === null || threshold === undefined) {
      fail(["defaultLowStockThreshold"], "Enter the default low-stock threshold.");
    } else if (Number.isNaN(threshold)) {
      fail(["defaultLowStockThreshold"], "Enter a whole number, for example 5.");
    } else {
      defaultLowStockThreshold = check("defaultLowStockThreshold", lowStockThresholdSchema, threshold) ?? 0;
    }

    const timeZone = check("timeZone", apiFields.timeZone.unwrap(), values.timeZone) ?? "";

    const codFee = amount("codFee", values.codFee, apiFields.codFee.unwrap(), "Enter the fee, or 0 for no fee.");
    const freeShippingFrom = values.freeShippingEnabled
      ? amount(
          "freeShippingFrom",
          values.freeShippingFrom,
          apiFields.freeShippingFrom.unwrap().unwrap(),
          "Enter the order amount from which shipping is free.",
        )
      : null;
    const codMaxOrderTotal = amount(
      "codMaxOrderTotal",
      values.codMaxOrderTotal,
      apiFields.codMaxOrderTotal.unwrap(),
      "Enter the highest order total for cash on delivery.",
    );
    const codMaxOpenOrders = count(
      "codMaxOpenOrders",
      values.codMaxOpenOrders,
      apiFields.codMaxOpenOrders.unwrap(),
      "Enter how many orders, for example 2.",
    );
    const unpaidHoldMinutes = count(
      "unpaidHoldMinutes",
      values.unpaidHoldMinutes,
      apiFields.unpaidHoldMinutes.unwrap(),
      "Enter the minutes, for example 30.",
    );
    const unpaidMaxOpenOrders = count(
      "unpaidMaxOpenOrders",
      values.unpaidMaxOpenOrders,
      apiFields.unpaidMaxOpenOrders.unwrap(),
      "Enter how many orders, for example 2.",
    );
    const fewLeftAt = count(
      "fewLeftAt",
      values.fewLeftAt,
      apiFields.fewLeftAt.unwrap(),
      "Enter the number of units, or 0.",
    );
    const returnWindowDays = count(
      "returnWindowDays",
      values.returnWindowDays,
      apiFields.returnWindowDays.unwrap(),
      "Enter the number of days, or 0.",
    );

    const parcelWeightGrams = count(
      "parcelWeightGrams",
      values.parcelWeightGrams,
      apiFields.parcelWeightGrams.unwrap(),
      "Enter the weight in grams, for example 600.",
    );
    const parcelLengthCm = count(
      "parcelLengthCm",
      values.parcelLengthCm,
      apiFields.parcelLengthCm.unwrap(),
      "Enter the length in cm.",
    );
    const parcelWidthCm = count(
      "parcelWidthCm",
      values.parcelWidthCm,
      apiFields.parcelWidthCm.unwrap(),
      "Enter the width in cm.",
    );
    const parcelHeightCm = count(
      "parcelHeightCm",
      values.parcelHeightCm,
      apiFields.parcelHeightCm.unwrap(),
      "Enter the height in cm.",
    );

    if (!valid) return z.NEVER;
    return {
      shopName,
      logoKey: values.logoKey,
      businessEmail,
      businessPhone,
      whatsappNumber,
      businessAddress,
      pickupSameAsBusiness: values.pickupSameAsBusiness,
      pickupAddress,
      gstRegistered: values.gstRegistered,
      gstin,
      invoicePrefix,
      defaultShippingCharge,
      defaultLowStockThreshold,
      timeZone,
      codEnabled: values.codEnabled,
      codFee,
      freeShippingFrom,
      codMaxOrderTotal,
      codMaxOpenOrders,
      unpaidHoldMinutes,
      unpaidMaxOpenOrders,
      fewLeftAt,
      returnWindowDays,
      autoInvoices: values.autoInvoices,
      parcelWeightGrams,
      parcelLengthCm,
      parcelWidthCm,
      parcelHeightCm,
    };
  });

/**
 * What the inputs hold: strings for the text inputs (an empty address is all ""), numbers for the numeric
 * inputs (NaN while their text is not a valid number), `pickupSameAsBusiness` for the pickup helper.
 */
export type SettingsFormValues = z.input<typeof settingsFormSchema>;

// ───────────── Addresses ─────────────

function canonicalState(state: string | null | undefined): string {
  const trimmed = (state ?? "").trim();
  return findStateByName(trimmed)?.name ?? trimmed;
}

/** Address comparison that ignores blank optional lines, the spelling of the state and the case of the country. */
export function sameAddress(
  a: Partial<PostalAddress> | null | undefined,
  b: Partial<PostalAddress> | null | undefined,
): boolean {
  if (!a || !b) return !a && !b;
  const key = (address: Partial<PostalAddress>) =>
    JSON.stringify([
      address.line1?.trim() ?? "",
      address.line2?.trim() ?? "",
      address.landmark?.trim() ?? "",
      address.city?.trim() ?? "",
      canonicalState(address.state),
      address.pincode?.trim() ?? "",
      (address.country?.trim() || "India").toLowerCase(),
    ]);
  return key(a) === key(b);
}

export function addressToFormValues(address: PostalAddress | null | undefined): PostalAddressFormValues {
  if (!address) return emptyPostalAddress();
  return {
    line1: address.line1 ?? "",
    line2: address.line2 ?? "",
    landmark: address.landmark ?? "",
    city: address.city ?? "",
    state: canonicalState(address.state),
    pincode: address.pincode ?? "",
    country: address.country?.trim() || "India",
  };
}

// ───────────── Settings ↔ form ─────────────

export function settingsToFormValues(settings: BusinessSettingsDto): SettingsFormValues {
  return {
    shopName: settings.shopName,
    logoKey: settings.logoKey,
    businessEmail: settings.businessEmail ?? "",
    businessPhone: settings.businessPhone ? formatPhone(settings.businessPhone) : "",
    whatsappNumber: settings.whatsappNumber ? formatPhone(settings.whatsappNumber) : "",
    businessAddress: addressToFormValues(settings.businessAddress),
    // No pickup address means couriers collect from the business address (that is what the API does).
    pickupSameAsBusiness:
      settings.pickupAddress === null || sameAddress(settings.pickupAddress, settings.businessAddress),
    pickupAddress: addressToFormValues(settings.pickupAddress),
    gstRegistered: settings.gstRegistered,
    gstin: settings.gstin ?? "",
    invoicePrefix: settings.invoicePrefix,
    defaultShippingCharge: settings.defaultShippingCharge,
    defaultLowStockThreshold: settings.defaultLowStockThreshold,
    timeZone: settings.timeZone,
    codEnabled: settings.codEnabled,
    codFee: settings.codFee,
    freeShippingEnabled: settings.freeShippingFrom !== null,
    // Turning free shipping on again starts from the usual amount.
    freeShippingFrom: settings.freeShippingFrom ?? DEFAULT_SHOP_RULES.freeShippingFrom,
    codMaxOrderTotal: settings.codMaxOrderTotal,
    codMaxOpenOrders: settings.codMaxOpenOrders,
    unpaidHoldMinutes: settings.unpaidHoldMinutes,
    unpaidMaxOpenOrders: settings.unpaidMaxOpenOrders,
    fewLeftAt: settings.fewLeftAt,
    returnWindowDays: settings.returnWindowDays,
    autoInvoices: settings.autoInvoices,
    parcelWeightGrams: settings.parcelWeightGrams,
    parcelLengthCm: settings.parcelLengthCm,
    parcelWidthCm: settings.parcelWidthCm,
    parcelHeightCm: settings.parcelHeightCm,
  };
}

/** Shop-rule fields compared one to one between the saved settings and the form. */
const SHOP_RULE_PATCH_FIELDS = [
  "codEnabled",
  "codFee",
  "freeShippingFrom",
  "codMaxOrderTotal",
  "codMaxOpenOrders",
  "unpaidHoldMinutes",
  "unpaidMaxOpenOrders",
  "fewLeftAt",
  "returnWindowDays",
  "autoInvoices",
] as const satisfies readonly (keyof SettingsFormOutput & keyof UpdateSettingsInput)[];

/** The usual parcel's fields, likewise. */
const PARCEL_PATCH_FIELDS = [
  "parcelWeightGrams",
  "parcelLengthCm",
  "parcelWidthCm",
  "parcelHeightCm",
] as const satisfies readonly (keyof SettingsFormOutput & keyof UpdateSettingsInput)[];

/**
 * The PATCH /settings body: only the fields whose value differs from `baseline` (the settings the form
 * was opened with). An empty object means there is nothing to save.
 */
export function buildSettingsPatch(baseline: BusinessSettingsDto, next: SettingsFormOutput): UpdateSettingsInput {
  const patch: UpdateSettingsInput = {};
  if (next.shopName !== baseline.shopName) patch.shopName = next.shopName;
  if (next.logoKey !== baseline.logoKey) patch.logoKey = next.logoKey;
  if (next.businessEmail !== baseline.businessEmail) patch.businessEmail = next.businessEmail;
  if (next.businessPhone !== baseline.businessPhone) patch.businessPhone = next.businessPhone;
  if (next.whatsappNumber !== baseline.whatsappNumber) patch.whatsappNumber = next.whatsappNumber;
  if (!sameAddress(next.businessAddress, baseline.businessAddress)) patch.businessAddress = next.businessAddress;

  // "Same as business address": keep an empty pickup address empty (the API then uses the business
  // address), otherwise store a copy of the business address.
  const pickupAddress = next.pickupSameAsBusiness
    ? baseline.pickupAddress === null
      ? null
      : next.businessAddress
    : next.pickupAddress;
  if (!sameAddress(pickupAddress, baseline.pickupAddress)) patch.pickupAddress = pickupAddress;

  if (next.gstRegistered !== baseline.gstRegistered) patch.gstRegistered = next.gstRegistered;
  // Turning registration off keeps the GSTIN (the owner's choice, 30 Nov 2026): orders placed with GST
  // still need it on their tax invoices. Emptying the field removes it.
  if (next.gstin !== baseline.gstin) patch.gstin = next.gstin;
  if (next.invoicePrefix !== baseline.invoicePrefix) patch.invoicePrefix = next.invoicePrefix;
  if (next.defaultShippingCharge !== baseline.defaultShippingCharge) {
    patch.defaultShippingCharge = next.defaultShippingCharge;
  }
  if (next.defaultLowStockThreshold !== baseline.defaultLowStockThreshold) {
    patch.defaultLowStockThreshold = next.defaultLowStockThreshold;
  }
  if (next.timeZone !== baseline.timeZone) patch.timeZone = next.timeZone;
  for (const field of [...SHOP_RULE_PATCH_FIELDS, ...PARCEL_PATCH_FIELDS]) {
    if (next[field] !== baseline[field]) Object.assign(patch, { [field]: next[field] });
  }
  return patch;
}

/**
 * Maps an API issue path to the form field that shows it. While the pickup address follows the business
 * address, pickup issues belong to the business address fields.
 */
export function settingsErrorPath(apiPath: string, pickupSameAsBusiness: boolean): string | null {
  if (!apiPath) return null;
  if (apiPath.startsWith("pickupAddress") && pickupSameAsBusiness) {
    return apiPath.replace(/^pickupAddress/, "businessAddress");
  }
  return apiPath;
}

// ───────────── Invoices & GST ─────────────

/** Indian financial year of a business-local date: "2026-11-26" → { label: "2026-27", short: "2627" }. */
export function financialYearOf(date: string): { label: string; short: string } {
  const { label, short } = financialYear(new Date(`${date}T12:00:00Z`), "UTC");
  return { label, short };
}

/**
 * The first invoice number of the financial year for a prefix being typed ("inv" → "INV/2627/00001"),
 * or null while the prefix is not valid (1–5 letters or digits).
 */
export function invoiceNumberExample(prefix: string, today: string): string | null {
  const normalized = prefix.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,5}$/.test(normalized)) return null;
  return formatInvoiceNumber(normalized, financialYearOf(today).short, 1);
}

/** The state a GSTIN is registered in (its first two digits), once at least two characters are typed. */
export function gstinState(gstin: string): { code: string; name: string } | null {
  const code = gstin.trim().slice(0, 2);
  const state = /^[0-9]{2}$/.test(code) ? findStateByCode(code) : undefined;
  return state ? { code: state.code, name: state.name } : null;
}
