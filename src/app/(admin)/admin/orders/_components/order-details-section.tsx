"use client";

import { FormDateTimeField } from "@/components/forms/date-fields";
import { FormTextareaField } from "@/components/forms/text-field";
import { labelOptions, ORDER_SOURCE_LABELS } from "@/components/shared/labels";
import { SectionCard } from "@/components/shared/section-card";
import type { PaymentMode } from "@/generated/prisma/enums";
import { formatINR } from "@/lib/money";
import { ORDER_NOTES_MAX } from "@/modules/orders/orders.schemas";

import { ChoiceChipsField, type ChoiceOption } from "./choice-chips-field";
import type { OrderFormApi, OrderFormMode } from "./order-form-model";
import type { ShopRuleHints } from "./use-shop-rule-defaults";

const SOURCE_OPTIONS: readonly ChoiceOption<string>[] = labelOptions(ORDER_SOURCE_LABELS);

const PREPAID_OPTION: ChoiceOption<string> = {
  value: "PREPAID",
  label: "Prepaid",
  description: "Paid before dispatch — UPI, bank transfer or cash.",
};

function codOption(codFee: number): ChoiceOption<string> {
  return {
    value: "COD",
    label: "Cash on delivery",
    description: `The courier collects the money when delivering.${codFee > 0 ? ` Adds a ${formatINR(codFee)} fee.` : ""}`,
  };
}

export interface OrderDetailsSectionProps {
  form: OrderFormApi;
  mode: OrderFormMode;
  /** Latest allowed order date (ISO), i.e. now. */
  maxPlacedAt: string;
  /** Shop rules: whether COD can be chosen, and its usual fee. */
  rules: Pick<ShopRuleHints, "codEnabled" | "codFee">;
  /** Edit mode: how the saved order is paid, and its COD fee. */
  savedOrder: { paymentMode: PaymentMode; codFee: number } | null;
}

/** Source, payment mode, order date and notes. */
export function OrderDetailsSection({ form, mode, maxPlacedAt, rules, savedOrder }: OrderDetailsSectionProps) {
  const control = form.control;
  // With cash on delivery switched off in the shop rules, new orders are prepaid; a saved COD order
  // can stay COD.
  const codAllowed = rules.codEnabled || savedOrder?.paymentMode === "COD";
  const paymentOptions = codAllowed ? [PREPAID_OPTION, codOption(rules.codFee)] : [PREPAID_OPTION];
  // Choosing COD adds the fee (the saved order's own fee, else the shop rules fee); prepaid has none.
  const onPaymentModeChange = (value: string) => {
    const fee = value !== "COD" ? 0 : savedOrder?.paymentMode === "COD" ? savedOrder.codFee : rules.codFee;
    form.setValue("codFee", fee, { shouldDirty: true, shouldValidate: value === "COD" });
  };
  return (
    <SectionCard id="order-details" title="Order details">
      <div className="flex flex-col gap-6">
        <ChoiceChipsField
          control={control}
          name="source"
          label="Where did the order come from?"
          options={SOURCE_OPTIONS}
          required
        />
        <ChoiceChipsField
          control={control}
          name="paymentMode"
          label="How will the customer pay?"
          options={paymentOptions}
          layout="cards"
          required
          onValueChange={onPaymentModeChange}
          description={
            codAllowed
              ? undefined
              : "Cash on delivery is switched off in Settings → Shop rules, so new orders are prepaid."
          }
        />
        <FormDateTimeField
          control={control}
          name="placedAt"
          label="Order date and time"
          optional={mode === "create"}
          max={maxPlacedAt}
          description={
            mode === "create"
              ? "Leave empty to use the current date and time. Change it for an order you received earlier."
              : "When the order was received."
          }
        />
        <div className="grid grid-cols-1 gap-x-4 gap-y-5 md:grid-cols-2">
          <FormTextareaField
            control={control}
            name="customerNotes"
            label="Customer notes"
            optional
            maxLength={ORDER_NOTES_MAX}
            description="Requests from the customer, such as gift wrapping or a delivery time."
          />
          <FormTextareaField
            control={control}
            name="internalNotes"
            label="Internal notes"
            optional
            maxLength={ORDER_NOTES_MAX}
            description="Only visible to you and your staff."
          />
        </div>
      </div>
    </SectionCard>
  );
}
