"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import * as React from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { FormSelectField } from "@/components/forms/choice-fields";
import { FormDateTimeField } from "@/components/forms/date-fields";
import { FormActions } from "@/components/forms/form-actions";
import { FormMoneyField } from "@/components/forms/numeric-fields";
import { FormTextareaField, FormTextField } from "@/components/forms/text-field";
import { useIdempotencyKey } from "@/hooks/use-idempotency-key";
import { apiSend } from "@/lib/http/client";
import { formatINR } from "@/lib/money";
import type { OrderDetailDto } from "@/modules/orders/orders.types";
import { SHIPMENT_STATUS_LABELS } from "@/modules/shipping/shipping.rules";
import { MANUAL_EVENT_STATUSES, manualShipmentEventSchema } from "@/modules/shipping/shipping.schemas";

import { Callout, ConsequenceList } from "./callout";
import { DialogFormBody, DialogFormFooter, FormDialog, FormServerError, reportSubmitError } from "./form-dialog";
import {
  addParseIssues,
  buildTrackingEventPayload,
  nextShipmentStatuses,
  totalUnits,
  trackingUpdateEffects,
  type ManualEventStatus,
  type TrackingFormValues,
} from "./order-detail-rules";
import { useOrderMutation, type ShipmentView } from "./use-order-data";

export interface TrackingUpdateDialogProps {
  order: OrderDetailDto;
  shipment: ShipmentView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Records a manual tracking update: POST /shipping/shipments/{id}/events. */
export function TrackingUpdateDialog({ order, shipment, open, onOpenChange }: TrackingUpdateDialogProps) {
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add tracking update"
      description={`The shipment is currently “${SHIPMENT_STATUS_LABELS[shipment.status]}”. Record what the courier reported.`}
    >
      {(helpers) => (
        <TrackingUpdateForm order={order} shipment={shipment} onBusyChange={helpers.setBusy} onDone={helpers.close} />
      )}
    </FormDialog>
  );
}

function TrackingUpdateForm({
  order,
  shipment,
  onBusyChange,
  onDone,
}: {
  order: OrderDetailDto;
  shipment: ShipmentView;
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
}) {
  const idempotency = useIdempotencyKey();
  const [openedAt] = React.useState(() => new Date().toISOString());
  // The choices and their consequences describe the shipment as it was when the dialog opened, so they
  // do not switch to the new status (a raw value in the select) while the dialog closes after saving.
  const [opened] = React.useState(() => ({ orderStatus: order.status, shipmentStatus: shipment.status }));
  const options = nextShipmentStatuses(opened.shipmentStatus);
  const isCod = shipment.paymentMode === "COD" && shipment.codAmount > 0;

  const schema = React.useMemo(
    () =>
      z
        .object({
          status: z.enum(MANUAL_EVENT_STATUSES, { error: "Choose the new status." }),
          occurredAt: z.string().optional(),
          location: z.string(),
          description: z.string(),
          codCollectedAmount: z.number().optional(),
        })
        .superRefine((values, ctx) => {
          if (!values.occurredAt)
            ctx.addIssue({ code: "custom", path: ["occurredAt"], message: "Enter when this happened." });
          // Required field: an emptied amount must not silently fall back to the expected amount.
          if (values.status === "DELIVERED" && isCod && values.codCollectedAmount === undefined) {
            ctx.addIssue({
              code: "custom",
              path: ["codCollectedAmount"],
              message: "Enter the cash the courier collected.",
            });
          }
          const result = manualShipmentEventSchema.safeParse(buildTrackingEventPayload(values, shipment));
          if (!result.success) addParseIssues(ctx, result.error.issues);
        }),
    [isCod, shipment],
  );
  const form = useForm<TrackingFormValues>({
    resolver: zodResolver(schema),
    mode: "onTouched",
    // The COD amount field only exists for a COD delivery; unmounted fields are left out.
    shouldUnregister: true,
    defaultValues: {
      status: options[0],
      occurredAt: openedAt,
      location: "",
      description: "",
      codCollectedAmount: shipment.codAmount,
    },
  });
  const status = useWatch({ control: form.control, name: "status" }) as ManualEventStatus | undefined;
  const effects = status
    ? trackingUpdateEffects({
        orderStatus: opened.orderStatus,
        shipment: { status: opened.shipmentStatus, paymentMode: shipment.paymentMode, codAmount: shipment.codAmount },
        target: status,
        units: totalUnits(order.items),
      })
    : [];
  const showCod = status === "DELIVERED" && isCod;

  const mutation = useOrderMutation(order.id, (values: TrackingFormValues) =>
    apiSend<ShipmentView>(
      "POST",
      `/shipping/shipments/${shipment.id}/events`,
      buildTrackingEventPayload(values, shipment),
      {
        idempotencyKey: idempotency.key,
      },
    ),
  );

  const onSubmit = form.handleSubmit(async (values) => {
    onBusyChange(true);
    try {
      const updated = await mutation.mutateAsync(values);
      toast.success(`Tracking updated: ${SHIPMENT_STATUS_LABELS[updated.status]}.`, {
        description:
          updated.status === "DELIVERED"
            ? "The order is marked as delivered."
            : updated.status === "RTO_DELIVERED"
              ? "Receive and inspect the returned parcel in Returns to restore stock."
              : undefined,
      });
      idempotency.reset();
      onBusyChange(false);
      onDone();
    } catch (error) {
      onBusyChange(false);
      reportSubmitError(form, error, { renewKey: idempotency.reset });
    }
  });

  const descriptionLabel =
    status === "DELIVERY_FAILED"
      ? "Reason for the failed attempt"
      : status === "RTO_INITIATED" || status === "RTO_IN_TRANSIT" || status === "RTO_DELIVERED"
        ? "Reason for the return"
        : "Details";

  return (
    <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
      <DialogFormBody>
        <FormServerError control={form.control} />
        <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
          <FormSelectField
            control={form.control}
            name="status"
            label="New status"
            required
            options={options.map((value) => ({ value, label: SHIPMENT_STATUS_LABELS[value] }))}
          />
          <FormDateTimeField control={form.control} name="occurredAt" label="When" required max={openedAt} />
          <FormTextField
            control={form.control}
            name="location"
            label="Location"
            optional
            maxLength={200}
            placeholder="e.g. Bengaluru hub"
            className="sm:col-span-2"
          />
        </div>
        <FormTextareaField
          control={form.control}
          name="description"
          label={descriptionLabel}
          optional
          rows={2}
          maxLength={500}
          placeholder={status === "DELIVERY_FAILED" ? "e.g. Customer not available" : undefined}
        />
        {showCod ? (
          <FormMoneyField
            control={form.control}
            name="codCollectedAmount"
            label="Cash collected by the courier"
            required
            description={`Expected ${formatINR(shipment.codAmount)}. Change it only if the courier collected a different amount.`}
          />
        ) : null}
        {effects.length > 0 ? (
          <Callout tone="info" title="What happens next">
            <ConsequenceList items={effects} className="mt-1" />
          </Callout>
        ) : null}
      </DialogFormBody>
      <DialogFormFooter>
        <FormActions control={form.control} submitLabel="Save update" pendingLabel="Saving…" onCancel={onDone} />
      </DialogFormFooter>
    </form>
  );
}
