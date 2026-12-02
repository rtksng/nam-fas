"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import * as React from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";

import { FormSelectField } from "@/components/forms/choice-fields";
import { FormDateTimeField } from "@/components/forms/date-fields";
import { FormActions } from "@/components/forms/form-actions";
import { FormMoneyField } from "@/components/forms/numeric-fields";
import { FormTextareaField, FormTextField } from "@/components/forms/text-field";
import { labelOptions, PAYMENT_METHOD_LABELS } from "@/components/shared/labels";
import { useIdempotencyKey } from "@/hooks/use-idempotency-key";
import { apiSend } from "@/lib/http/client";
import { formatINR } from "@/lib/money";
import type { OrderDetailDto } from "@/modules/orders/orders.types";
import {
  MANUAL_PAYMENT_METHODS,
  recordPaymentSchema,
  type ManualPaymentMethod,
} from "@/modules/payments/payments.schemas";
import type { PaymentMutationResult } from "@/modules/payments/payments.types";

import { Callout } from "./callout";
import { codOverCollection } from "./order-detail-rules";
import { DialogFormBody, DialogFormFooter, FormDialog, FormServerError, reportSubmitError } from "./form-dialog";
import { useOrderMutation } from "./use-order-data";

const METHOD_OPTIONS = labelOptions(PAYMENT_METHOD_LABELS, MANUAL_PAYMENT_METHODS);
const STATUS_OPTIONS = [
  { value: "SUCCEEDED", label: "Payment received" },
  { value: "FAILED", label: "Failed attempt (kept for your records)" },
];
const REFERENCE_LABELS: Record<ManualPaymentMethod, { label: string; placeholder: string }> = {
  UPI: { label: "UPI transaction ID (UTR)", placeholder: "e.g. 412345678901" },
  BANK_TRANSFER: { label: "Bank reference number", placeholder: "e.g. NEFT/IMPS reference" },
  CASH: { label: "Receipt number", placeholder: "Optional" },
  OTHER: { label: "Reference", placeholder: "Optional" },
};

export interface RecordPaymentDialogProps {
  order: OrderDetailDto;
  balanceDue: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Records a manual payment (UPI, bank transfer, cash, other) or a failed attempt: POST /payments. */
export function RecordPaymentDialog({ order, balanceDue, open, onOpenChange }: RecordPaymentDialogProps) {
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Record payment"
      description={`Order ${order.orderNumber} · balance due ${formatINR(balanceDue)}`}
    >
      {(helpers) => (
        <RecordPaymentForm
          order={order}
          balanceDue={balanceDue}
          onBusyChange={helpers.setBusy}
          onDone={helpers.close}
        />
      )}
    </FormDialog>
  );
}

function RecordPaymentForm({
  order,
  balanceDue,
  onBusyChange,
  onDone,
}: {
  order: OrderDetailDto;
  balanceDue: number;
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
}) {
  const idempotency = useIdempotencyKey();
  const [openedAt] = React.useState(() => new Date().toISOString());
  const schema = React.useMemo(
    () =>
      recordPaymentSchema.superRefine((values, ctx) => {
        if (!values.paidAt)
          ctx.addIssue({ code: "custom", path: ["paidAt"], message: "Enter when the payment was made." });
        if (values.status === "SUCCEEDED" && values.amount > balanceDue) {
          ctx.addIssue({
            code: "custom",
            path: ["amount"],
            message: `This is more than the balance due of ${formatINR(balanceDue)}.`,
          });
        }
      }),
    [balanceDue],
  );
  type Input = z.input<typeof schema>;
  type Output = z.output<typeof schema>;

  const form = useForm<Input, unknown, Output>({
    resolver: zodResolver(schema),
    mode: "onTouched",
    defaultValues: {
      orderId: order.id,
      method: "UPI",
      amount: balanceDue,
      status: "SUCCEEDED",
      transactionReference: "",
      paidAt: openedAt,
      notes: "",
    },
  });
  const method = useWatch({ control: form.control, name: "method" });
  const status = useWatch({ control: form.control, name: "status" });
  const amount = useWatch({ control: form.control, name: "amount" });
  const reference = REFERENCE_LABELS[method] ?? REFERENCE_LABELS.OTHER;
  // A COD advance after booking: the courier still collects the booked amount (warned, not refused).
  const { courierCollects, dueAfter, overCollection } = codOverCollection(
    order,
    balanceDue,
    status === "SUCCEEDED" && typeof amount === "number" ? amount : 0,
  );

  const mutation = useOrderMutation(order.id, (values: Output) =>
    apiSend<PaymentMutationResult>("POST", "/payments", values, { idempotencyKey: idempotency.key }),
  );

  const onSubmit = form.handleSubmit(async (values) => {
    onBusyChange(true);
    try {
      const result = await mutation.mutateAsync(values);
      if (values.status === "FAILED") {
        toast.success("Failed payment attempt recorded.");
      } else {
        toast.success(`Payment of ${formatINR(values.amount)} recorded.`, {
          description:
            result.summary.balanceDue === 0
              ? "The order is now fully paid."
              : `Still due: ${formatINR(result.summary.balanceDue)}.`,
        });
      }
      idempotency.reset();
      onBusyChange(false);
      onDone();
    } catch (error) {
      onBusyChange(false);
      reportSubmitError(form, error, { renewKey: idempotency.reset });
    }
  });

  return (
    <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
      <DialogFormBody>
        <FormServerError control={form.control} />
        {order.paymentMode === "COD" ? (
          <Callout tone="info">
            This is a cash-on-delivery order. Money the courier collects is recorded automatically when the shipment is
            marked delivered — record here only money you received directly (for example an advance).
          </Callout>
        ) : null}
        {overCollection > 0 ? (
          <Callout tone="warning" title="The courier will still collect the booked amount">
            The courier collects {formatINR(courierCollects)} on delivery: that amount was fixed when the shipment was
            booked. After this payment only {formatINR(dueAfter)} is due, so the customer would pay{" "}
            {formatINR(overCollection)} too much. Ask the courier to change the amount it collects, or refund the extra
            to the customer after delivery.
          </Callout>
        ) : null}
        <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
          <FormSelectField
            control={form.control}
            name="method"
            label="Payment method"
            required
            options={METHOD_OPTIONS}
          />
          <FormMoneyField control={form.control} name="amount" label="Amount" required />
          <FormSelectField
            control={form.control}
            name="status"
            label="Result"
            required
            options={STATUS_OPTIONS}
            description={
              status === "FAILED" ? "A failed attempt is kept for your records but does not count as paid." : undefined
            }
          />
          <FormDateTimeField control={form.control} name="paidAt" label="Paid on" required max={openedAt} />
          <FormTextField
            control={form.control}
            name="transactionReference"
            label={reference.label}
            placeholder={reference.placeholder}
            optional
            maxLength={120}
            description="A reference can be recorded only once, which prevents duplicate entries."
            className="sm:col-span-2"
          />
        </div>
        <FormTextareaField control={form.control} name="notes" label="Notes" optional rows={2} maxLength={500} />
      </DialogFormBody>
      <DialogFormFooter>
        <FormActions control={form.control} submitLabel="Record payment" pendingLabel="Recording…" onCancel={onDone} />
      </DialogFormFooter>
    </form>
  );
}
