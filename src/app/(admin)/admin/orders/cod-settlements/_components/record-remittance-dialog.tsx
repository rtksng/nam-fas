"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";

import { FormDateTimeField } from "@/components/forms/date-fields";
import { FormActions } from "@/components/forms/form-actions";
import { FormErrorSummary } from "@/components/forms/form-error-summary";
import { FormMoneyField } from "@/components/forms/numeric-fields";
import { FormTextareaField, FormTextField } from "@/components/forms/text-field";
import { DateText } from "@/components/shared/date-time-text";
import { labelFor, SHIPPING_PROVIDER_LABELS } from "@/components/shared/labels";
import { Money } from "@/components/shared/money";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { applyApiFieldErrors, apiSend, getErrorMessage } from "@/lib/http/client";
import { formatINR } from "@/lib/money";
import { queryKeys } from "@/lib/query-keys";
import type { CodSettlementDto } from "@/modules/payments/payments.types";

import {
  remainingToSettle,
  remittanceDefaults,
  remittancePreview,
  remittanceSchema,
  toRemittancePayload,
  type RemittanceFormInput,
  type RemittanceFormOutput,
} from "./cod-settlement-model";

export interface RecordRemittanceDialogProps {
  /** The settlement to update; null = closed. */
  settlement: CodSettlementDto | null;
  onClose: () => void;
}

/** Records what the courier has paid for one COD parcel (cumulative amounts). */
export function RecordRemittanceDialog({ settlement, onClose }: RecordRemittanceDialogProps) {
  const [busy, setBusy] = React.useState(false);
  return (
    <Dialog
      open={settlement !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg" showCloseButton={!busy}>
        {settlement ? (
          <RemittanceForm key={settlement.id} settlement={settlement} onBusyChange={setBusy} onDone={onClose} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function RemittanceForm({
  settlement,
  onBusyChange,
  onDone,
}: {
  settlement: CodSettlementDto;
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const collected = settlement.collectedAmount;
  const [setup] = React.useState(() => ({
    schema: remittanceSchema(collected),
    now: new Date().toISOString(),
  }));
  const form = useForm<RemittanceFormInput, unknown, RemittanceFormOutput>({
    resolver: zodResolver(setup.schema),
    defaultValues: remittanceDefaults(settlement),
    mode: "onTouched",
  });
  const [settled, deductions] = useWatch({ control: form.control, name: ["settledAmount", "deductionAmount"] });
  const preview = remittancePreview(collected, settled, deductions);
  const remaining = remainingToSettle(collected, deductions);

  const onSubmit = form.handleSubmit(async (values) => {
    onBusyChange(true);
    try {
      const updated = await apiSend<CodSettlementDto>(
        "PATCH",
        `/payments/cod-settlements/${settlement.id}`,
        toRemittancePayload(values),
      );
      void queryClient.invalidateQueries({ queryKey: ["payments"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.orders.detail(settlement.orderId) });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success(
        updated.status === "SETTLED"
          ? `COD for ${updated.orderNumber} is fully settled`
          : `Remittance saved for ${updated.orderNumber}`,
        {
          description:
            updated.pendingAmount > 0
              ? `${formatINR(updated.pendingAmount)} is still to be paid by the courier.`
              : undefined,
        },
      );
      onBusyChange(false);
      onDone();
    } catch (error) {
      onBusyChange(false);
      if (!applyApiFieldErrors(form, error)) {
        const message = getErrorMessage(error);
        form.setError("root.server", { type: "server", message });
        toast.error(message);
      }
    }
  });

  return (
    <>
      <DialogHeader>
        <DialogTitle>Record courier remittance</DialogTitle>
        <DialogDescription>
          Order {settlement.orderNumber} ·{" "}
          {settlement.courierName || labelFor(SHIPPING_PROVIDER_LABELS, settlement.provider)}
          {settlement.awbNumber ? ` · AWB ${settlement.awbNumber}` : ""}
        </DialogDescription>
      </DialogHeader>

      <dl className="grid grid-cols-2 gap-3 rounded-lg bg-muted/60 p-3 text-sm sm:grid-cols-3">
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">Collected by courier</dt>
          <dd className="font-medium">
            <Money value={collected} />
          </dd>
          <dd className="text-xs text-muted-foreground">
            on <DateText value={settlement.collectedAt} />
          </dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">Recorded so far</dt>
          <dd className="font-medium">
            <Money value={settlement.settledAmount} />
          </dd>
          {settlement.deductionAmount > 0 ? (
            <dd className="text-xs text-muted-foreground">
              + <Money value={settlement.deductionAmount} /> deducted
            </dd>
          ) : null}
          {settlement.settledAt && settlement.settledAmount + settlement.deductionAmount > 0 ? (
            <dd className="text-xs text-muted-foreground">
              last on <DateText value={settlement.settledAt} />
            </dd>
          ) : null}
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">Status</dt>
          <dd>
            <StatusBadge kind="codSettlement" status={settlement.status} />
          </dd>
        </div>
      </dl>

      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
        <FormErrorSummary control={form.control} />
        <div className="flex flex-col gap-2">
          <FormMoneyField
            control={form.control}
            name="settledAmount"
            label="Total received from the courier for this parcel"
            required
            requiredMessage="Enter the amount received (0 if nothing has arrived yet)."
            description="This is the running total, including any earlier payments for this parcel — not just today’s amount."
          />
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto w-fit px-0"
            onClick={() => form.setValue("settledAmount", remaining, { shouldDirty: true, shouldValidate: true })}
          >
            Fill in the remaining {formatINR(remaining)}
          </Button>
        </div>
        <FormMoneyField
          control={form.control}
          name="deductionAmount"
          label="Kept by the courier (total)"
          required
          requiredMessage="Enter 0 if the courier kept nothing."
          description="COD charges or other amounts the courier deducted instead of paying you."
        />

        <p className="rounded-lg border px-3 py-2 text-sm" aria-live="polite">
          {preview ? (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-muted-foreground">After saving:</span>
              {preview.pending > 0 ? (
                <span>
                  <Money value={preview.pending} className="font-medium" /> still to be paid
                </span>
              ) : (
                <span className="font-medium">nothing left to collect</span>
              )}
              <StatusBadge kind="codSettlement" status={preview.status} />
            </span>
          ) : (
            <span className="text-muted-foreground">Enter the amounts to see what is still to be paid.</span>
          )}
        </p>

        <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
          <FormTextField
            control={form.control}
            name="settlementReference"
            label="Remittance reference"
            optional
            placeholder="UTR or bank reference"
            maxLength={120}
            autoComplete="off"
          />
          <FormDateTimeField
            control={form.control}
            name="settledAt"
            label="Date received"
            optional
            max={setup.now}
            description="When this money reached you. Leave empty to use the current date and time."
          />
        </div>
        <FormTextareaField control={form.control} name="notes" label="Notes" optional maxLength={500} rows={2} />

        <FormActions
          control={form.control}
          submitLabel="Save remittance"
          pendingLabel="Saving…"
          onCancel={onDone}
          className="-mx-4 -mb-4 rounded-b-xl border-t bg-muted/50 p-4"
        />
      </form>
    </>
  );
}
