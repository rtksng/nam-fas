"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import * as React from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";

import { FormSelectField } from "@/components/forms/choice-fields";
import { FormDateTimeField } from "@/components/forms/date-fields";
import { FormActions } from "@/components/forms/form-actions";
import { FormMoneyField } from "@/components/forms/numeric-fields";
import { FormTextareaField, FormTextField } from "@/components/forms/text-field";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { labelOptions, PAYMENT_METHOD_LABELS } from "@/components/shared/labels";
import { useIdempotencyKey } from "@/hooks/use-idempotency-key";
import { apiSend } from "@/lib/http/client";
import { formatINR } from "@/lib/money";
import { recordRefundSchema, REFUND_METHODS, type ManualPaymentMethod } from "@/modules/payments/payments.schemas";
import type { PaymentDto, RefundMutationResult } from "@/modules/payments/payments.types";

import { DialogFormBody, DialogFormFooter, FormDialog, FormServerError, reportSubmitError } from "./form-dialog";
import { useOrderMutation } from "./use-order-data";

const METHOD_OPTIONS = labelOptions(PAYMENT_METHOD_LABELS, REFUND_METHODS);

export interface RefundDialogProps {
  orderId: string;
  payment: PaymentDto | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Records money returned to the customer against one payment: POST /payments/{id}/refunds. */
export function RefundDialog({ orderId, payment, open, onOpenChange }: RefundDialogProps) {
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Record refund"
      description={
        payment
          ? `Against the ${PAYMENT_METHOD_LABELS[payment.method]} payment of ${formatINR(payment.amount)}. Up to ${formatINR(payment.refundableAmount)} can be refunded.`
          : "Record money returned to the customer."
      }
    >
      {(helpers) =>
        payment ? (
          // Keyed by payment: a dialog reopened quickly for another payment never keeps the previous form.
          <RefundForm
            key={payment.id}
            orderId={orderId}
            payment={payment}
            onBusyChange={helpers.setBusy}
            onDone={helpers.close}
          />
        ) : null
      }
    </FormDialog>
  );
}

function RefundForm({
  orderId,
  payment,
  onBusyChange,
  onDone,
}: {
  orderId: string;
  payment: PaymentDto;
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
}) {
  const idempotency = useIdempotencyKey();
  const [openedAt] = React.useState(() => new Date().toISOString());
  const refundable = payment.refundableAmount;
  const schema = React.useMemo(
    () =>
      recordRefundSchema.superRefine((values, ctx) => {
        if (!values.refundedAt)
          ctx.addIssue({ code: "custom", path: ["refundedAt"], message: "Enter when the money was returned." });
        if (values.amount > refundable) {
          ctx.addIssue({
            code: "custom",
            path: ["amount"],
            message: `At most ${formatINR(refundable)} can be refunded for this payment.`,
          });
        }
      }),
    [refundable],
  );
  type Input = z.input<typeof schema>;
  type Output = z.output<typeof schema>;

  const defaultMethod: ManualPaymentMethod | undefined = (REFUND_METHODS as readonly string[]).includes(payment.method)
    ? (payment.method as ManualPaymentMethod)
    : undefined;
  const form = useForm<Input, unknown, Output>({
    resolver: zodResolver(schema),
    mode: "onTouched",
    defaultValues: {
      amount: refundable,
      reason: "",
      method: defaultMethod,
      reference: "",
      refundedAt: openedAt,
      notes: "",
    },
  });

  const mutation = useOrderMutation(orderId, (values: Output) =>
    apiSend<RefundMutationResult>("POST", `/payments/${payment.id}/refunds`, values, {
      idempotencyKey: idempotency.key,
    }),
  );
  // A recorded refund cannot be undone, so a valid form first asks for confirmation. The values are kept
  // after closing so the confirmation text does not change while it animates out.
  const [confirmValues, setConfirmValues] = React.useState<Output | null>(null);
  const [confirmOpen, setConfirmOpen] = React.useState(false);

  const onSubmit = form.handleSubmit((values) => {
    setConfirmValues(values);
    setConfirmOpen(true);
  });

  async function recordRefund(values: Output) {
    onBusyChange(true);
    try {
      await mutation.mutateAsync(values);
      toast.success(`Refund of ${formatINR(values.amount)} recorded.`);
      idempotency.reset();
      onBusyChange(false);
      onDone();
    } catch (error) {
      // The confirmation closes; the problem is shown in the form, next to the field when possible.
      onBusyChange(false);
      reportSubmitError(form, error, { renewKey: idempotency.reset });
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
      <DialogFormBody>
        <FormServerError control={form.control} />
        <p className="text-sm text-muted-foreground">
          Record the refund after you have sent the money back. This does not send money by itself.
        </p>
        <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
          <FormMoneyField control={form.control} name="amount" label="Refund amount" required />
          <FormDateTimeField control={form.control} name="refundedAt" label="Refunded on" required max={openedAt} />
          <FormSelectField
            control={form.control}
            name="method"
            label="Refunded via"
            optional
            options={METHOD_OPTIONS}
            placeholder="Choose how the money was returned"
            noneLabel="Not specified"
          />
          <FormTextField control={form.control} name="reference" label="Refund reference" optional maxLength={120} />
        </div>
        <FormTextareaField
          control={form.control}
          name="reason"
          label="Reason"
          required
          rows={2}
          maxLength={500}
          placeholder="e.g. Saree returned damaged"
        />
        <FormTextareaField control={form.control} name="notes" label="Notes" optional rows={2} maxLength={500} />
      </DialogFormBody>
      <DialogFormFooter>
        <FormActions
          control={form.control}
          submitLabel="Record refund"
          pendingLabel="Recording…"
          onCancel={onDone}
          isPending={mutation.isPending}
        />
      </DialogFormFooter>
      {/* Portalled: its buttons are outside the <form> element, so they never submit it. */}
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={confirmValues ? `Record a refund of ${formatINR(confirmValues.amount)}?` : "Record this refund?"}
        description={`Against the ${PAYMENT_METHOD_LABELS[payment.method]} payment of ${formatINR(payment.amount)}. A recorded refund cannot be changed or removed later.`}
        confirmLabel="Record refund"
        pendingLabel="Recording…"
        cancelLabel="Go back"
        onConfirm={async () => {
          if (confirmValues) await recordRefund(confirmValues);
        }}
      >
        <p className="text-sm text-muted-foreground">
          The order&apos;s net paid amount goes down by this amount. Recording it does not send any money.
        </p>
      </ConfirmDialog>
    </form>
  );
}
