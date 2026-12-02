import "server-only";

import { DEFAULT_TIME_ZONE } from "@/config/constants";
import { Prisma } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import { db, type Db, withTransaction } from "@/lib/db";
import { BusinessRuleError, ValidationError } from "@/lib/errors";
import type { PostalAddress } from "@/lib/validation/address";
import { findStateByCode, findStateByName } from "@/lib/validation/indian-states";
import { diffFields, recordAudit } from "@/modules/audit/audit.service";
import { getStorage } from "@/lib/storage";
import { deleteStoredImage, isKeyForPurpose } from "@/lib/storage/images";

import type { UpdateSettings } from "./settings.schemas";
import { shopRulesFrom, type ShopRules } from "./shop-rules";

export const SETTINGS_ID = 1;

export interface BusinessSettingsDto {
  shopName: string;
  logoKey: string | null;
  logoUrl: string | null;
  businessEmail: string | null;
  businessPhone: string | null;
  whatsappNumber: string | null;
  businessAddress: PostalAddress | null;
  pickupAddress: PostalAddress | null;
  gstRegistered: boolean;
  gstin: string | null;
  invoicePrefix: string;
  currency: "INR";
  /** Shop rule: the shipping charge (paise). */
  defaultShippingCharge: number;
  defaultLowStockThreshold: number;
  timeZone: string;
  // Shop rules (see shop-rules.ts)
  codEnabled: boolean;
  codFee: number;
  freeShippingFrom: number | null;
  codMaxOrderTotal: number;
  codMaxOpenOrders: number;
  unpaidHoldMinutes: number;
  unpaidMaxOpenOrders: number;
  fewLeftAt: number;
  returnWindowDays: number;
  autoInvoices: boolean;
  // The usual parcel for one saree (see parcel.ts)
  parcelWeightGrams: number;
  parcelLengthCm: number;
  parcelWidthCm: number;
  parcelHeightCm: number;
  updatedAt: string | null;
}

/** The settings a new shop starts with (the shop rules have their own defaults in shop-rules.ts). */
export const SETTINGS_DEFAULTS = {
  shopName: "My Saree Shop",
  invoicePrefix: "INV",
  defaultShippingCharge: 0,
  defaultLowStockThreshold: 5,
  timeZone: DEFAULT_TIME_ZONE,
} as const;

/** Reads the singleton settings row (creating it with defaults on first access). */
export async function getSettings(client: Db = db): Promise<BusinessSettingsDto> {
  let row = await client.businessSettings.findUnique({ where: { id: SETTINGS_ID } });
  if (!row) {
    row = await client.businessSettings.upsert({
      where: { id: SETTINGS_ID },
      create: { id: SETTINGS_ID, ...SETTINGS_DEFAULTS },
      update: {},
    });
  }
  return {
    shopName: row.shopName,
    logoKey: row.logoKey,
    logoUrl: row.logoKey ? getStorage().publicUrl(row.logoKey) : null,
    businessEmail: row.businessEmail,
    businessPhone: row.businessPhone,
    whatsappNumber: row.whatsappNumber,
    businessAddress: (row.businessAddress as PostalAddress | null) ?? null,
    pickupAddress: (row.pickupAddress as PostalAddress | null) ?? null,
    gstRegistered: row.gstRegistered,
    gstin: row.gstin,
    invoicePrefix: row.invoicePrefix,
    currency: "INR",
    defaultShippingCharge: row.defaultShippingCharge,
    defaultLowStockThreshold: row.defaultLowStockThreshold,
    timeZone: row.timeZone,
    codEnabled: row.codEnabled,
    codFee: row.codFee,
    freeShippingFrom: row.freeShippingFrom,
    codMaxOrderTotal: row.codMaxOrderTotal,
    codMaxOpenOrders: row.codMaxOpenOrders,
    unpaidHoldMinutes: row.unpaidHoldMinutes,
    unpaidMaxOpenOrders: row.unpaidMaxOpenOrders,
    fewLeftAt: row.fewLeftAt,
    returnWindowDays: row.returnWindowDays,
    autoInvoices: row.autoInvoices,
    parcelWeightGrams: row.parcelWeightGrams,
    parcelLengthCm: row.parcelLengthCm,
    parcelWidthCm: row.parcelWidthCm,
    parcelHeightCm: row.parcelHeightCm,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * The shop rules: the one reader for checkout, the order form defaults and background jobs (inside a
 * transaction, pass it so the rules are read in it).
 */
export async function getShopRules(client: Db = db): Promise<ShopRules> {
  return shopRulesFrom(await getSettings(client));
}

/** Business state used for GST place-of-supply decisions (GSTIN state code wins over the address). */
export function getBusinessStateName(settings: Pick<BusinessSettingsDto, "gstin" | "businessAddress">): string | null {
  const fromGstin = settings.gstin ? findStateByCode(settings.gstin.slice(0, 2)) : undefined;
  if (fromGstin) return fromGstin.name;
  const fromAddress = findStateByName(settings.businessAddress?.state);
  return fromAddress?.name ?? settings.businessAddress?.state ?? null;
}

const AUDITED_FIELDS = [
  "shopName",
  "logoKey",
  "businessEmail",
  "businessPhone",
  "whatsappNumber",
  "businessAddress",
  "pickupAddress",
  "gstRegistered",
  "gstin",
  "invoicePrefix",
  "defaultShippingCharge",
  "defaultLowStockThreshold",
  "timeZone",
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
  "parcelWeightGrams",
  "parcelLengthCm",
  "parcelWidthCm",
  "parcelHeightCm",
] as const;

/** Shop-rule fields: a change to any of them is recorded as its own audit action. */
const SHOP_RULE_FIELDS: ReadonlySet<string> = new Set([
  "defaultShippingCharge",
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
]);

export async function updateSettings(input: UpdateSettings, ctx: ServiceContext): Promise<BusinessSettingsDto> {
  const before = await getSettings();
  const next = { ...before, ...input };
  if (next.gstRegistered && !next.gstin) {
    throw new BusinessRuleError("GSTIN is required when the business is GST-registered.");
  }
  if (input.logoKey) await assertLogoAvailable(input.logoKey);

  await withTransaction(async (tx) => {
    await tx.businessSettings.update({
      where: { id: SETTINGS_ID },
      data: {
        ...(input.shopName !== undefined && { shopName: input.shopName }),
        ...(input.logoKey !== undefined && { logoKey: input.logoKey }),
        ...(input.businessEmail !== undefined && { businessEmail: input.businessEmail }),
        ...(input.businessPhone !== undefined && { businessPhone: input.businessPhone }),
        ...(input.whatsappNumber !== undefined && { whatsappNumber: input.whatsappNumber }),
        ...(input.businessAddress !== undefined && { businessAddress: input.businessAddress ?? Prisma.DbNull }),
        ...(input.pickupAddress !== undefined && { pickupAddress: input.pickupAddress ?? Prisma.DbNull }),
        ...(input.gstRegistered !== undefined && { gstRegistered: input.gstRegistered }),
        ...(input.gstin !== undefined && { gstin: input.gstin }),
        ...(input.invoicePrefix !== undefined && { invoicePrefix: input.invoicePrefix }),
        ...(input.defaultShippingCharge !== undefined && { defaultShippingCharge: input.defaultShippingCharge }),
        ...(input.defaultLowStockThreshold !== undefined && {
          defaultLowStockThreshold: input.defaultLowStockThreshold,
        }),
        ...(input.timeZone !== undefined && { timeZone: input.timeZone }),
        ...(input.codEnabled !== undefined && { codEnabled: input.codEnabled }),
        ...(input.codFee !== undefined && { codFee: input.codFee }),
        ...(input.freeShippingFrom !== undefined && { freeShippingFrom: input.freeShippingFrom }),
        ...(input.codMaxOrderTotal !== undefined && { codMaxOrderTotal: input.codMaxOrderTotal }),
        ...(input.codMaxOpenOrders !== undefined && { codMaxOpenOrders: input.codMaxOpenOrders }),
        ...(input.unpaidHoldMinutes !== undefined && { unpaidHoldMinutes: input.unpaidHoldMinutes }),
        ...(input.unpaidMaxOpenOrders !== undefined && { unpaidMaxOpenOrders: input.unpaidMaxOpenOrders }),
        ...(input.fewLeftAt !== undefined && { fewLeftAt: input.fewLeftAt }),
        ...(input.returnWindowDays !== undefined && { returnWindowDays: input.returnWindowDays }),
        ...(input.autoInvoices !== undefined && { autoInvoices: input.autoInvoices }),
        ...(input.parcelWeightGrams !== undefined && { parcelWeightGrams: input.parcelWeightGrams }),
        ...(input.parcelLengthCm !== undefined && { parcelLengthCm: input.parcelLengthCm }),
        ...(input.parcelWidthCm !== undefined && { parcelWidthCm: input.parcelWidthCm }),
        ...(input.parcelHeightCm !== undefined && { parcelHeightCm: input.parcelHeightCm }),
      },
    });
    const changes = diffFields(
      before as unknown as Record<string, unknown>,
      input as Record<string, unknown>,
      AUDITED_FIELDS,
    );
    // Shop rules get their own entry (old and new value of each), so rule changes are easy to find.
    const ruleChanges = Object.fromEntries(Object.entries(changes).filter(([field]) => SHOP_RULE_FIELDS.has(field)));
    const otherChanges = Object.fromEntries(Object.entries(changes).filter(([field]) => !SHOP_RULE_FIELDS.has(field)));
    if (Object.keys(otherChanges).length > 0) {
      await recordAudit(tx, ctx, {
        action: "settings.updated",
        entityType: "settings",
        entityId: String(SETTINGS_ID),
        summary: `Updated business settings: ${Object.keys(otherChanges).join(", ")}`,
        changes: otherChanges,
      });
    }
    if (Object.keys(ruleChanges).length > 0) {
      await recordAudit(tx, ctx, {
        action: "settings.shop_rules_updated",
        entityType: "settings",
        entityId: String(SETTINGS_ID),
        summary: `Changed shop rules: ${Object.keys(ruleChanges).join(", ")}`,
        changes: ruleChanges,
      });
    }
  });

  const after = await getSettings();
  // Best effort, after commit: the replaced logo and its thumbnail are no longer referenced.
  if (before.logoKey && before.logoKey !== after.logoKey) await deleteStoredImage(before.logoKey);
  return after;
}

/** The logo key must come from an upload with purpose "logo" and the file must exist. */
async function assertLogoAvailable(key: string): Promise<void> {
  if (!isKeyForPurpose(key, "logo")) {
    const message = "This image was not uploaded as a logo. Please upload the logo again.";
    throw new ValidationError(message, [{ path: "logoKey", message }]);
  }
  if (!(await getStorage().exists(key))) {
    const message = "The uploaded logo could not be found. Please upload it again.";
    throw new ValidationError(message, [{ path: "logoKey", message }]);
  }
}
