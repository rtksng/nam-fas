"use client";

import { Globe } from "lucide-react";
import { useWatch, type Control } from "react-hook-form";

import { FormSwitchField } from "@/components/forms/choice-fields";
import { FormMoneyField, FormNumberField } from "@/components/forms/numeric-fields";
import { SectionCard } from "@/components/shared/section-card";
import { FieldDescription, FieldLegend, FieldSet } from "@/components/ui/field";
import { Separator } from "@/components/ui/separator";
import { formatINR } from "@/lib/money";
import { SHOP_RULE_LIMITS } from "@/modules/settings/shop-rules";

import type { SettingsFormOutput, SettingsFormValues } from "./settings-form-model";

type SettingsControl = Control<SettingsFormValues, unknown, SettingsFormOutput>;

const range = (limits: { min: number; max: number }) => `${limits.min} – ${limits.max}`;

/**
 * Settings → Shop rules: shipping, cash on delivery and the values the shop website will use, in one
 * place. New orders follow them; orders already placed keep their own charges.
 */
export function ShopRulesSection({ control }: { control: SettingsControl }) {
  const freeShippingEnabled = useWatch({ control, name: "freeShippingEnabled" });

  return (
    <SectionCard
      id="shop-rules"
      title="Shop rules"
      description="Change a value here and every new order follows it. Orders already placed keep the charges they were placed with."
    >
      <div className="flex flex-col gap-6">
        <FieldSet className="gap-4">
          <FieldLegend>Shipping</FieldLegend>
          <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
            <FormMoneyField
              control={control}
              name="defaultShippingCharge"
              label="Shipping charge"
              required
              requiredMessage="Enter the shipping charge, or 0 for free shipping."
              description="Added to new orders. You can still change it on any order. Enter 0 for free shipping."
            />
            <div className="flex flex-col gap-3">
              <FormSwitchField
                control={control}
                name="freeShippingEnabled"
                label="Free shipping for bigger orders"
                description="No shipping charge once the items come to a set amount."
              />
              {freeShippingEnabled ? (
                <FormMoneyField
                  control={control}
                  name="freeShippingFrom"
                  label="Free shipping from"
                  required
                  requiredMessage="Enter the order amount from which shipping is free."
                  description="Orders whose items come to this amount or more, after discounts, ship free."
                />
              ) : null}
            </div>
          </div>
        </FieldSet>

        <Separator />

        <FieldSet className="gap-4">
          <FieldLegend>Cash on delivery</FieldLegend>
          <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
            <FormSwitchField
              control={control}
              name="codEnabled"
              label="Offer cash on delivery"
              description="When it is off, new orders must be prepaid. Orders already placed are not affected."
            />
            <FormMoneyField
              control={control}
              name="codFee"
              label="Cash on delivery fee"
              required
              requiredMessage="Enter the fee, or 0 for no fee."
              description={`Added to every cash on delivery order as its own line, up to ${formatINR(SHOP_RULE_LIMITS.codFee.max)}. You can change it on any order. Enter 0 for no fee.`}
            />
          </div>
        </FieldSet>

        <Separator />

        <FieldSet className="gap-4">
          <FieldLegend className="flex items-center gap-2">
            <Globe className="size-4 text-muted-foreground" aria-hidden="true" />
            For the shop website
          </FieldLegend>
          <FieldDescription className="-mt-2">
            These apply once your shop website is live. Nothing uses them yet, so you can set them now.
          </FieldDescription>
          <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
            <FormMoneyField
              control={control}
              name="codMaxOrderTotal"
              label="Highest order total for cash on delivery"
              required
              requiredMessage="Enter the highest order total for cash on delivery."
              description="Bigger website orders must be paid online."
            />
            <FormNumberField
              control={control}
              name="codMaxOpenOrders"
              label="Open cash on delivery orders per customer"
              required
              suffix="orders"
              requiredMessage="Enter how many orders, for example 2."
              placeholder={range(SHOP_RULE_LIMITS.codMaxOpenOrders)}
              description="A customer with this many undelivered cash on delivery orders must pay online for the next one."
            />
            <FormNumberField
              control={control}
              name="unpaidHoldMinutes"
              label="Unpaid online orders hold stock for"
              required
              suffix="minutes"
              requiredMessage="Enter the minutes, for example 30."
              placeholder={range(SHOP_RULE_LIMITS.unpaidHoldMinutes)}
              description="While the customer pays, the items are set aside. Unpaid after this time, the order is cancelled."
            />
            <FormNumberField
              control={control}
              name="unpaidMaxOpenOrders"
              label="Unpaid online orders per customer"
              required
              suffix="orders"
              requiredMessage="Enter how many orders, for example 2."
              placeholder={range(SHOP_RULE_LIMITS.unpaidMaxOpenOrders)}
              description="Stops one customer from holding a lot of stock without paying."
            />
            <FormNumberField
              control={control}
              name="fewLeftAt"
              label="Show “Only a few left” at"
              required
              suffix="or fewer"
              requiredMessage="Enter the number of units, or 0."
              placeholder={range(SHOP_RULE_LIMITS.fewLeftAt)}
              description="Customers never see stock numbers. Enter 0 to never show it."
            />
            <FormNumberField
              control={control}
              name="returnWindowDays"
              label="Return window after delivery"
              required
              suffix="days"
              requiredMessage="Enter the number of days, or 0."
              placeholder={range(SHOP_RULE_LIMITS.returnWindowDays)}
              description="Customers can ask for a return this many days after delivery; you approve each one. Enter 0 for no returns through the website."
            />
            <FormSwitchField
              control={control}
              name="autoInvoices"
              label="Issue invoices automatically"
              description="Online orders get their invoice when paid, cash on delivery orders when delivered."
              className="sm:col-span-2"
            />
          </div>
        </FieldSet>
      </div>
    </SectionCard>
  );
}
