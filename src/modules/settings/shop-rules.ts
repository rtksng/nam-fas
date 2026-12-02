/**
 * Shop rules (client-safe): the business values the owner changes once in Settings → Shop rules, and
 * every part of the system follows (docs/storefront-plan.md, section 3).
 *
 * - Stored as columns of the single business_settings row. `business_settings_shop_rules_chk` in the
 *   database holds the same limits as {@link SHOP_RULE_LIMITS}.
 * - Read them on the server with `getShopRules()` (settings.service.ts) and in the admin UI with
 *   {@link shopRulesFrom} on the settings. No rule value is typed anywhere else in the code.
 * - Orders store the shipping charge and COD fee they were placed with, so a changed rule never alters
 *   an earlier order or its invoice. On admin orders the rules are defaults the owner can change.
 */
import { MONEY_LIMITS } from "@/config/constants";

export interface ShopRules {
  /** Cash on delivery can be chosen for new orders. */
  codEnabled: boolean;
  /** Added to every COD order as its own line (paise). */
  codFee: number;
  /** The shipping charge for an order (paise; the `defaultShippingCharge` setting). */
  shippingCharge: number;
  /** Orders whose goods come to at least this much ship free (paise); null = never free. */
  freeShippingFrom: number | null;
  /** Website: the highest order total that may be paid cash on delivery (paise). */
  codMaxOrderTotal: number;
  /** Website: open COD orders a customer may have at once. */
  codMaxOpenOrders: number;
  /** Website: how long an unpaid online order holds its stock (minutes). */
  unpaidHoldMinutes: number;
  /** Website: unpaid online orders a customer may have at once. */
  unpaidMaxOpenOrders: number;
  /** Website: show "Only a few left" at this many units or fewer (0 = never). */
  fewLeftAt: number;
  /** Website: days after delivery in which a customer may ask for a return. */
  returnWindowDays: number;
  /** Website: invoices are issued automatically (online orders when paid, COD orders on delivery). */
  autoInvoices: boolean;
}

/** Limits of each rule: the Zod schema and the database check use these exact numbers. */
export const SHOP_RULE_LIMITS = {
  /** ₹0–₹500. */
  codFee: { min: 0, max: MONEY_LIMITS.maxCodFee },
  /** ₹0–₹1,00,000. */
  shippingCharge: { min: 0, max: MONEY_LIMITS.maxShippingCharge },
  /** ₹0–₹10,00,000. */
  freeShippingFrom: { min: 0, max: 100_000_000 },
  /** ₹1–₹10,00,000. */
  codMaxOrderTotal: { min: 100, max: 100_000_000 },
  codMaxOpenOrders: { min: 1, max: 20 },
  unpaidHoldMinutes: { min: 10, max: 240 },
  unpaidMaxOpenOrders: { min: 1, max: 20 },
  fewLeftAt: { min: 0, max: 100 },
  returnWindowDays: { min: 0, max: 30 },
} as const;

/** The owner's decisions (storefront-plan.md, section 10); also the database column defaults. */
export const DEFAULT_SHOP_RULES: ShopRules = {
  codEnabled: true,
  codFee: 3_900,
  shippingCharge: 0,
  freeShippingFrom: 300_000,
  codMaxOrderTotal: 1_000_000,
  codMaxOpenOrders: 2,
  unpaidHoldMinutes: 30,
  unpaidMaxOpenOrders: 2,
  fewLeftAt: 3,
  returnWindowDays: 3,
  autoInvoices: true,
};

/** The settings fields that hold the shop rules (as `GET /api/v1/settings` returns them). */
export type ShopRuleSettings = Omit<ShopRules, "shippingCharge"> & { defaultShippingCharge: number };

/** The rules out of the business settings. */
export function shopRulesFrom(settings: ShopRuleSettings): ShopRules {
  return {
    codEnabled: settings.codEnabled,
    codFee: settings.codFee,
    shippingCharge: settings.defaultShippingCharge,
    freeShippingFrom: settings.freeShippingFrom,
    codMaxOrderTotal: settings.codMaxOrderTotal,
    codMaxOpenOrders: settings.codMaxOpenOrders,
    unpaidHoldMinutes: settings.unpaidHoldMinutes,
    unpaidMaxOpenOrders: settings.unpaidMaxOpenOrders,
    fewLeftAt: settings.fewLeftAt,
    returnWindowDays: settings.returnWindowDays,
    autoInvoices: settings.autoInvoices,
  };
}

/**
 * The shipping charge the rules give an order whose goods come to `goodsTotal` paise (the items after
 * product and order discounts, before shipping and the COD fee): free from `freeShippingFrom`.
 */
export function shippingChargeFor(
  goodsTotal: number,
  rules: Pick<ShopRules, "shippingCharge" | "freeShippingFrom">,
): number {
  return rules.freeShippingFrom !== null && goodsTotal >= rules.freeShippingFrom ? 0 : rules.shippingCharge;
}

/** The COD fee the rules give an order paid this way. */
export function codFeeFor(paymentMode: "PREPAID" | "COD", rules: Pick<ShopRules, "codFee">): number {
  return paymentMode === "COD" ? rules.codFee : 0;
}
