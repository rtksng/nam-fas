"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import * as React from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";

import { FormActions } from "@/components/forms/form-actions";
import { FormMoneyField } from "@/components/forms/numeric-fields";
import { FormTextareaField, FormTextField } from "@/components/forms/text-field";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useIdempotencyKey } from "@/hooks/use-idempotency-key";
import { apiGet, apiSend, isApiError } from "@/lib/http/client";
import { formatINR } from "@/lib/money";
import { queryKeys } from "@/lib/query-keys";
import type { PaymentDto } from "@/modules/payments/payments.types";
import { gatewayMethodLabel } from "@/modules/razorpay/razorpay.rules";
import { razorpayRefundSchema } from "@/modules/razorpay/razorpay.schemas";
import type { GatewayRefundResult } from "@/modules/razorpay/razorpay.types";

import { DialogFormBody, DialogFormFooter, FormDialog, FormServerError, reportSubmitError } from "./form-dialog";
import { useOrderMutation } from "./use-order-data";

export interface RazorpayRefundDialogProps {
  orderId: string;
  payment: PaymentDto | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Switch to recording a refund made another way (UPI, bank transfer, cash). */
  onRecordInstead: () => void;
}

/**
 * Sends a refund through Razorpay: POST /payments/{id}/razorpay-refunds. It asks for the two-step code (or
 * the password while two-step sign-in is off), so an open session alone cannot move money.
 */
export function RazorpayRefundDialog({
  orderId,
  payment,
  open,
  onOpenChange,
  onRecordInstead,
}: RazorpayRefundDialogProps) {
  const how = payment ? gatewayMethodLabel(payment.gatewayMethod) : null;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Refund through Razorpay"
      description={
        payment
          ? `Of the ${formatINR(payment.amount)} Razorpay payment${how ? ` (${how})` : ""}. Up to ${formatINR(payment.refundableAmount)} can be refunded.`
          : "Send money back to the customer through Razorpay."
      }
    >
      {(helpers) =>
        payment ? (
          <RazorpayRefundForm
            key={payment.id}
            orderId={orderId}
            payment={payment}
            onBusyChange={helpers.setBusy}
            onDone={helpers.close}
            onRecordInstead={() => {
              helpers.close();
              onRecordInstead();
            }}
          />
        ) : null
      }
    </FormDialog>
  );
}

function RazorpayRefundForm({
  orderId,
  payment,
  onBusyChange,
  onDone,
  onRecordInstead,
}: {
  orderId: string;
  payment: PaymentDto;
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
  onRecordInstead: () => void;
}) {
  const idempotency = useIdempotencyKey();
  const twoFactor = useQuery({
    queryKey: queryKeys.twoFactor(),
    queryFn: ({ signal }) => apiGet<{ enabled: boolean }>("/auth/two-factor", undefined, { signal }),
  });
  const proof = twoFactor.data ? (twoFactor.data.enabled ? "code" : "password") : null;
  const refundable = payment.refundableAmount;
  const schema = React.useMemo(
    () =>
      razorpayRefundSchema.superRefine((values, ctx) => {
        if (values.amount > refundable) {
          ctx.addIssue({
            code: "custom",
            path: ["amount"],
            message: `At most ${formatINR(refundable)} can be refunded for this payment.`,
          });
        }
        if (proof === "code" && !values.code) {
          ctx.addIssue({
            code: "custom",
            path: ["code"],
            message: "Enter the 6-digit code from your authenticator app, or a recovery code.",
          });
        }
        if (proof === "password" && !values.password) {
          ctx.addIssue({ code: "custom", path: ["password"], message: "Enter your password." });
        }
      }),
    [refundable, proof],
  );
  type Input = z.input<typeof schema>;
  type Output = z.output<typeof schema>;
  const form = useForm<Input, unknown, Output>({
    resolver: zodResolver(schema),
    mode: "onTouched",
    defaultValues: { amount: refundable, reason: "", code: "", password: "" },
  });

  const mutation = useOrderMutation(orderId, (values: Output) =>
    apiSend<GatewayRefundResult>(
      "POST",
      `/payments/${payment.id}/razorpay-refunds`,
      {
        amount: values.amount,
        reason: values.reason,
        ...(proof === "code" ? { code: values.code } : { password: values.password }),
      },
      { idempotencyKey: idempotency.key },
    ),
  );

  const onSubmit = form.handleSubmit(async (values) => {
    onBusyChange(true);
    try {
      const { gatewayRefund } = await mutation.mutateAsync(values);
      const amount = formatINR(gatewayRefund.amount);
      if (gatewayRefund.status === "PROCESSED") {
        toast.success(`Refund of ${amount} sent. It usually reaches the customer in 5–7 working days.`);
      } else if (gatewayRefund.status === "PENDING") {
        toast.success(`Razorpay accepted the refund of ${amount}. It is on its way to the customer.`);
      } else {
        toast.message(
          "Razorpay has not answered yet. The shop keeps trying, and the refund shows here as “Sending to Razorpay”.",
        );
      }
      idempotency.reset();
      onBusyChange(false);
      onDone();
    } catch (error) {
      onBusyChange(false);
      // Razorpay refused this request for good: a corrected try is a new request.
      if (isApiError(error, "PROVIDER_ERROR")) idempotency.reset();
      form.setValue("code", "");
      reportSubmitError(form, error, { renewKey: idempotency.reset });
    }
  });

  return (
    <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
      <DialogFormBody>
        <FormServerError control={form.control} />
        <p className="text-sm text-muted-foreground">
          Razorpay sends the money back to how the customer paid (UPI, card or bank). It usually reaches them in 5–7
          working days. The refund comes out of your Razorpay balance, and Razorpay keeps its fee on the original
          payment. A refund cannot be undone.
        </p>
        <FormMoneyField control={form.control} name="amount" label="Refund amount" required />
        <FormTextareaField
          control={form.control}
          name="reason"
          label="Reason"
          required
          rows={2}
          maxLength={500}
          placeholder="e.g. Order cancelled by the customer"
        />
        {proof === "code" ? (
          <FormTextField
            control={form.control}
            name="code"
            label="Code from your authenticator app"
            description="No phone at hand? A recovery code works too."
            required
            autoComplete="one-time-code"
            maxLength={24}
            inputClassName="font-mono tracking-wider"
          />
        ) : proof === "password" ? (
          <FormTextField
            control={form.control}
            name="password"
            label="Your password"
            description="Refunds ask for your password while two-step sign-in is off. Turning it on in Settings protects refunds better."
            required
            type="password"
            autoComplete="current-password"
            maxLength={128}
          />
        ) : twoFactor.isError ? (
          <p role="alert" className="text-sm text-destructive">
            Could not check your sign-in settings. Close this and try again.
          </p>
        ) : (
          <Skeleton className="h-16 w-full" />
        )}
        <Button type="button" variant="link" size="sm" className="h-auto w-fit px-0" onClick={onRecordInstead}>
          Returned the money another way? Record that refund instead
        </Button>
      </DialogFormBody>
      <DialogFormFooter>
        <FormActions
          control={form.control}
          submitLabel="Send refund"
          pendingLabel="Sending…"
          onCancel={onDone}
          isPending={mutation.isPending}
          disabled={proof === null}
        />
      </DialogFormFooter>
    </form>
  );
}
