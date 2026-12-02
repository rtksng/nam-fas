"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import * as React from "react";
import { useController, useForm, type Control } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { FormDateField } from "@/components/forms/date-fields";
import { controlA11yProps, FieldFrame, getFieldIds } from "@/components/forms/field-frame";
import { FormActions } from "@/components/forms/form-actions";
import { useBusinessSettings } from "@/components/providers/settings-provider";
import { Input } from "@/components/ui/input";
import { addDaysToDateOnly, toZonedDateOnly } from "@/lib/datetime";
import { apiSend } from "@/lib/http/client";
import { schedulePickupSchema } from "@/modules/shipping/shipping.schemas";

import { DialogFormBody, DialogFormFooter, FormDialog, FormServerError, reportSubmitError } from "./form-dialog";
import { useOrderMutation, type ShipmentView } from "./use-order-data";

type PickupFormValues = { pickupDate: string; pickupTime: string };

export interface SchedulePickupDialogProps {
  orderId: string;
  shipment: ShipmentView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Requests a courier pickup: POST /shipping/shipments/{id}/pickup. */
export function SchedulePickupDialog({ orderId, shipment, open, onOpenChange }: SchedulePickupDialogProps) {
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title="Schedule pickup"
      description={`Ask ${shipment.courierName} to collect the parcel from your pickup address (within the next 7 days).`}
    >
      {(helpers) => (
        <SchedulePickupForm
          orderId={orderId}
          shipment={shipment}
          onBusyChange={helpers.setBusy}
          onDone={helpers.close}
        />
      )}
    </FormDialog>
  );
}

function SchedulePickupForm({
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
  const { timeZone } = useBusinessSettings();
  const [today] = React.useState(() => toZonedDateOnly(new Date(), timeZone));
  const lastDay = addDaysToDateOnly(today, 7);
  const schema = React.useMemo(
    () =>
      z
        .object({ pickupDate: z.string({ error: "Choose the pickup date." }), pickupTime: z.string() })
        .superRefine((values, ctx) => {
          if (values.pickupDate && (values.pickupDate < today || values.pickupDate > lastDay)) {
            ctx.addIssue({
              code: "custom",
              path: ["pickupDate"],
              message: "Choose a date from today up to 7 days ahead.",
            });
          }
          const result = schedulePickupSchema.safeParse(values);
          if (!result.success) {
            for (const issue of result.error.issues) {
              const field = issue.path[0] === "pickupTime" ? "pickupTime" : "pickupDate";
              ctx.addIssue({ code: "custom", path: [field], message: issue.message });
            }
          }
        }),
    [today, lastDay],
  );
  const form = useForm<PickupFormValues>({
    resolver: zodResolver(schema),
    mode: "onTouched",
    defaultValues: { pickupDate: addDaysToDateOnly(today, 1), pickupTime: "11:00" },
  });

  const mutation = useOrderMutation(orderId, (values: PickupFormValues) =>
    apiSend<ShipmentView>("POST", `/shipping/shipments/${shipment.id}/pickup`, values),
  );

  const onSubmit = form.handleSubmit(async (values) => {
    onBusyChange(true);
    try {
      await mutation.mutateAsync(values);
      toast.success("Pickup scheduled.");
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
        <FormServerError control={form.control} />
        <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
          <FormDateField
            control={form.control}
            name="pickupDate"
            label="Pickup date"
            required
            min={today}
            max={lastDay}
          />
          <TimeField control={form.control} name="pickupTime" label="Ready from" />
        </div>
      </DialogFormBody>
      <DialogFormFooter>
        <FormActions
          control={form.control}
          submitLabel="Schedule pickup"
          pendingLabel="Scheduling…"
          onCancel={onDone}
        />
      </DialogFormFooter>
    </form>
  );
}

/** 24-hour "HH:MM" time input (native picker). */
function TimeField({
  control,
  name,
  label,
}: {
  control: Control<PickupFormValues>;
  name: "pickupTime";
  label: string;
}) {
  const {
    field: { ref: fieldRef, name: fieldName, value: fieldValue, onChange: fieldOnChange, onBlur: fieldOnBlur },
    fieldState,
  } = useController({ control, name });
  const ids = getFieldIds(name);
  const error = fieldState.error?.message;
  return (
    <FieldFrame control={control} name={name} ids={ids} label={label} error={error} required>
      <Input
        {...controlA11yProps(ids, { invalid: Boolean(error), hasDescription: false, required: true })}
        ref={fieldRef}
        name={fieldName}
        type="time"
        value={fieldValue}
        onChange={(event) => fieldOnChange(event.target.value)}
        onBlur={fieldOnBlur}
        className="w-full sm:max-w-40"
      />
    </FieldFrame>
  );
}
