"use client";

import * as React from "react";
import { useWatch } from "react-hook-form";

import { useBusinessSettings } from "@/components/providers/settings-provider";
import { shopRulesFrom } from "@/modules/settings/shop-rules";

import type { OrderFormApi } from "./order-form-model";
import type { OrderQuoteState } from "./use-order-quote";

/** What the shop rules say for the order on the form (Settings → Shop rules). */
export interface ShopRuleHints {
  /** The shipping charge the rules give this order (free from the free-shipping amount); null until priced. */
  shippingCharge: number | null;
  /** The usual shipping charge. */
  usualShippingCharge: number;
  /** Goods value from which shipping is free; null = never free. */
  freeShippingFrom: number | null;
  codEnabled: boolean;
  /** The usual COD fee. */
  codFee: number;
  /** The shipping charge field still follows the rules (a new order the admin has not changed by hand). */
  shippingFollowsRules: boolean;
}

/**
 * The shop rules on the order form. The latest server quote reports them (always current); until the
 * first quote arrives, the settings do.
 *
 * On a new order the shipping charge follows the rules, so it turns free once the items reach the
 * free-shipping amount, until the admin types a charge of their own: `shippingChargeAuto` holds the
 * value the form put in the field itself, and any other value was typed. An existing order starts with
 * `shippingChargeAuto` null, so it keeps the charge it was saved with and the form only offers the rules'
 * value.
 */
export function useShopRuleDefaults(form: OrderFormApi, quote: OrderQuoteState): ShopRuleHints {
  const settings = useBusinessSettings();
  const fallback = shopRulesFrom(settings);
  const quoted = quote.quote?.rules;
  const ruleShipping = quote.isCurrent && quoted ? quoted.shippingCharge : null;
  const [shippingCharge, autoValue] = useWatch({
    control: form.control,
    name: ["shippingCharge", "shippingChargeAuto"],
  });
  const follows = autoValue !== null && autoValue !== undefined && shippingCharge === autoValue;

  React.useEffect(() => {
    if (!follows || ruleShipping === null || ruleShipping === autoValue) return;
    form.setValue("shippingChargeAuto", ruleShipping);
    form.setValue("shippingCharge", ruleShipping, { shouldValidate: true });
  }, [follows, ruleShipping, autoValue, form]);

  return {
    shippingCharge: ruleShipping,
    usualShippingCharge: quoted?.usualShippingCharge ?? fallback.shippingCharge,
    freeShippingFrom: quoted ? quoted.freeShippingFrom : fallback.freeShippingFrom,
    codEnabled: quoted?.codEnabled ?? fallback.codEnabled,
    codFee: quoted?.codFee ?? fallback.codFee,
    shippingFollowsRules: follows,
  };
}
