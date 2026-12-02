"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import * as React from "react";
import { useForm, useFormState } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { FormDateField } from "@/components/forms/date-fields";
import { FormActions } from "@/components/forms/form-actions";
import { FormErrorSummary } from "@/components/forms/form-error-summary";
import { FormMoneyField } from "@/components/forms/numeric-fields";
import { FormTextareaField, FormTextField } from "@/components/forms/text-field";
import { apiSend } from "@/lib/http/client";
import { updateShipmentSchema } from "@/modules/shipping/shipping.schemas";

import { DialogFormBody, DialogFormFooter, FormDialog, reportSubmitError } from "./form-dialog";
import {
  addParseIssues,
  buildShipmentUpdatePayload,
  shipmentToFormValues,
  type UpdateShipmentFormValues,
} from "./order-detail-rules";
import { useOrderMutation, type ShipmentView } from "./use-order-data";

export interface UpdateShipmentDialogProps {
  orderId: string;
  shipment: ShipmentView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Edits shipment details: PATCH /shipping/shipments/{id} (only the changed fields are sent). */
export function UpdateShipmentDialog({ orderId, shipment, open, onOpenChange }: UpdateShipmentDialogProps) {
  const manual = shipment.provider === "MANUAL";
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Update shipment details"
      description={
        manual
          ? "Correct the courier details or add the AWB number, costs and delivery estimate."
          : "The courier and AWB number come from the courier booking; you can add costs, the delivery estimate and notes."
      }
    >
      {(helpers) => (
        <UpdateShipmentForm
          orderId={orderId}
          shipment={shipment}
          onBusyChange={helpers.setBusy}
          onDone={helpers.close}
        />
      )}
    </FormDialog>
  );
}

function UpdateShipmentForm({
  orderId,
  shipment,
  onBusyChange,
  onDone,
}: {
  orderId: string;
  shipment: ShipmentView;
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
}) {
  const manual = shipment.provider === "MANUAL";
  const schema = React.useMemo(
    () =>
      z
        .object({
          courierName: z.string(),
          awbNumber: z.string(),
          trackingUrl: z.string(),
          actualCourierCost: z.number().nullable().optional(),
          rtoCharges: z.number().nullable().optional(),
          estimatedDeliveryDate: z.string().nullable().optional(),
          deliveryNotes: z.string(),
        })
        .superRefine((values, ctx) => {
          if (manual && !values.courierName.trim()) {
            ctx.addIssue({ code: "custom", path: ["courierName"], message: "Enter the courier name." });
          }
          const result = updateShipmentSchema.safeParse(buildShipmentUpdatePayload(shipment, values));
          if (!result.success) addParseIssues(ctx, result.error.issues);
        }),
    [manual, shipment],
  );
  const form = useForm<UpdateShipmentFormValues>({
    resolver: zodResolver(schema),
    mode: "onTouched",
    defaultValues: shipmentToFormValues(shipment),
  });
  const { isDirty } = useFormState({ control: form.control });

  const mutation = useOrderMutation(orderId, (values: UpdateShipmentFormValues) =>
    apiSend<ShipmentView>("PATCH", `/shipping/shipments/${shipment.id}`, buildShipmentUpdatePayload(shipment, values)),
  );

  const onSubmit = form.handleSubmit(async (values) => {
    const payload = buildShipmentUpdatePayload(shipment, values);
    if (Object.keys(payload).length === 0) {
      toast.info("Nothing changed.");
      onDone();
      return;
    }
    onBusyChange(true);
    try {
      const updated = await mutation.mutateAsync(values);
      const booked = shipment.status === "PENDING" && updated.status === "BOOKED";
      toast.success(booked ? `AWB ${updated.awbNumber} saved. The shipment is now booked.` : "Shipment details saved.");
      onBusyChange(false);
      onDone();
    } catch (error) {
      onBusyChange(false);
      reportSubmitError(form, error);
    }
  });

  return (
    <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
      <DialogFormBody>
        <FormErrorSummary control={form.control} />
        {manual ? (
          <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
            <FormTextField control={form.control} name="courierName" label="Courier name" required maxLength={80} />
            <FormTextField
              control={form.control}
              name="awbNumber"
              label="AWB / tracking number"
              optional
              maxLength={64}
              transform={(value) => value.toUpperCase()}
              description={shipment.status === "PENDING" ? "Adding it marks the shipment as Booked." : undefined}
            />
          </div>
        ) : null}
        <FormTextField
          control={form.control}
          name="trackingUrl"
          label="Tracking link"
          optional
          type="url"
          inputMode="url"
          placeholder="https://…"
          maxLength={500}
        />
        <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
          <FormMoneyField
            control={form.control}
            name="actualCourierCost"
            label="Courier cost"
            optional
            emptyValue={null}
            description="What you pay the courier for this parcel."
          />
          <FormMoneyField
            control={form.control}
            name="rtoCharges"
            label="Return (RTO) charges"
            optional
            emptyValue={null}
            description="Extra charges when the parcel comes back to you."
          />
          <FormDateField
            control={form.control}
            name="estimatedDeliveryDate"
            label="Estimated delivery date"
            optional
            emptyValue={null}
          />
        </div>
        <FormTextareaField
          control={form.control}
          name="deliveryNotes"
          label="Notes"
          optional
          rows={3}
          maxLength={2000}
        />
      </DialogFormBody>
      <DialogFormFooter>
        <FormActions
          control={form.control}
          submitLabel="Save details"
          pendingLabel="Saving…"
          onCancel={onDone}
          disabled={!isDirty}
        />
      </DialogFormFooter>
    </form>
  );
}
