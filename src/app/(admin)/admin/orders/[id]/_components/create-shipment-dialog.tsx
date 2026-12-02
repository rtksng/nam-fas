"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { MapPin } from "lucide-react";
import * as React from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { FormSelectField } from "@/components/forms/choice-fields";
import { FormDateField } from "@/components/forms/date-fields";
import { FormActions } from "@/components/forms/form-actions";
import { FormErrorSummary } from "@/components/forms/form-error-summary";
import { FormMoneyField, FormNumberField } from "@/components/forms/numeric-fields";
import { FormTextareaField, FormTextField } from "@/components/forms/text-field";
import { SHIPPING_PROVIDER_LABELS } from "@/components/shared/labels";
import { Money } from "@/components/shared/money";
import { useBusinessSettings } from "@/components/providers/settings-provider";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { ShippingProvider } from "@/generated/prisma/enums";
import { useIdempotencyKey } from "@/hooks/use-idempotency-key";
import { apiGet, apiSend, getErrorMessage } from "@/lib/http/client";
import { toZonedDateOnly } from "@/lib/datetime";
import { formatINR } from "@/lib/money";
import type { OrderDetailDto } from "@/modules/orders/orders.types";
import type { ServiceabilityResult } from "@/modules/shipping/providers/types";
import { parcelDefaultsFrom } from "@/modules/settings/parcel";
import { createShipmentSchema } from "@/modules/shipping/shipping.schemas";

import { Callout } from "./callout";
import { DialogFormBody, DialogFormFooter, FormDialog, reportSubmitError } from "./form-dialog";
import {
  addParseIssues,
  buildCreateShipmentPayload,
  courierRejectedBooking,
  defaultPackage,
  preferredShippingProvider,
  selectableProviders,
  totalUnits,
  type CreateShipmentFormValues,
} from "./order-detail-rules";
import { useOrderMutation, useShippingProviders, type ShipmentView } from "./use-order-data";

const numberField = (message: string) => z.number({ error: message });

export interface CreateShipmentDialogProps {
  order: OrderDetailDto;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Creates the order's shipment: POST /shipping/shipments (manual courier or a configured courier API). */
export function CreateShipmentDialog({ order, open, onOpenChange }: CreateShipmentDialogProps) {
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="xl"
      title="Create shipment"
      description={`Record how order ${order.orderNumber} is sent. Creating a shipment does not change stock — stock is deducted when the parcel is picked up.`}
    >
      {(helpers) => <CreateShipmentForm order={order} onBusyChange={helpers.setBusy} onDone={helpers.close} />}
    </FormDialog>
  );
}

function CreateShipmentForm({
  order,
  onBusyChange,
  onDone,
}: {
  order: OrderDetailDto;
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
}) {
  const settings = useBusinessSettings();
  const { timeZone } = settings;
  const [today] = React.useState(() => toZonedDateOnly(new Date(), timeZone));
  const idempotency = useIdempotencyKey();
  const providersQuery = useShippingProviders();
  const providers = selectableProviders(providersQuery.data ?? []);
  const providerOptions = (providers.length > 0 ? providers : [{ code: "MANUAL" as const, name: "Manual" }]).map(
    (provider) => ({
      value: provider.code,
      label: SHIPPING_PROVIDER_LABELS[provider.code],
    }),
  );

  const schema = React.useMemo(
    () =>
      z
        .object({
          provider: z.enum(["MANUAL", "DELHIVERY"]),
          courierName: z.string(),
          awbNumber: z.string(),
          trackingUrl: z.string(),
          weightGrams: numberField("Enter the weight in grams."),
          lengthCm: numberField("Enter the length in cm."),
          widthCm: numberField("Enter the width in cm."),
          heightCm: numberField("Enter the height in cm."),
          actualCourierCost: z.number().nullable().optional(),
          estimatedDeliveryDate: z.string().nullable().optional(),
          deliveryNotes: z.string(),
        })
        .superRefine((values, ctx) => {
          // Validate exactly what will be sent, with the API's own schema.
          const result = createShipmentSchema.safeParse(buildCreateShipmentPayload(order.id, values));
          if (!result.success) addParseIssues(ctx, result.error.issues);
        }),
    [order.id],
  );

  // Delhivery is the shop's courier: once it is set up, a new shipment starts with it.
  const preferredProvider = preferredShippingProvider(providers);
  const form = useForm<CreateShipmentFormValues>({
    resolver: zodResolver(schema),
    mode: "onTouched",
    defaultValues: {
      provider: preferredProvider,
      courierName: "",
      awbNumber: "",
      trackingUrl: "",
      // The shop's usual parcel (Settings → Parcels), grown for the number of sarees.
      ...defaultPackage(totalUnits(order.items), parcelDefaultsFrom(settings)),
      actualCourierCost: undefined,
      estimatedDeliveryDate: undefined,
      deliveryNotes: "",
    },
  });
  // The courier list can arrive after the form opens: switch to Delhivery then, unless a courier was picked.
  React.useEffect(() => {
    if (!form.getFieldState("provider").isDirty && form.getValues("provider") !== preferredProvider) {
      form.resetField("provider", { defaultValue: preferredProvider });
    }
  }, [form, preferredProvider]);
  const provider = useWatch({ control: form.control, name: "provider" });
  const isManual = provider === "MANUAL";
  const balanceDue = order.paymentSummary.balanceDue;
  const collectsCod = order.paymentMode === "COD" && balanceDue > 0;

  const mutation = useOrderMutation(order.id, (values: CreateShipmentFormValues) =>
    apiSend<ShipmentView>("POST", "/shipping/shipments", buildCreateShipmentPayload(order.id, values), {
      idempotencyKey: idempotency.key,
    }),
  );

  const onSubmit = form.handleSubmit(async (values) => {
    onBusyChange(true);
    try {
      const shipment = await mutation.mutateAsync(values);
      if (shipment.bookingUncertain) {
        toast.warning("The courier did not confirm the booking yet.", {
          description: "Use “Resolve booking” on the shipment before doing anything else.",
          duration: 10_000,
        });
      } else if (shipment.awbNumber) {
        toast.success(`Shipment created with AWB ${shipment.awbNumber}.`);
      } else {
        toast.success("Shipment created.", {
          description: "Add the AWB number with “Update details” when you have it.",
        });
      }
      idempotency.reset();
      onBusyChange(false);
      onDone();
    } catch (error) {
      onBusyChange(false);
      // The rejected booking was stored under this key; retrying with it would replay "created".
      if (courierRejectedBooking(error)) idempotency.reset();
      reportSubmitError(form, error, { renewKey: idempotency.reset });
    }
  });

  return (
    <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
      <DialogFormBody>
        <FormErrorSummary control={form.control} />
        <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
          {providerOptions.length > 1 ? (
            <FormSelectField
              control={form.control}
              name="provider"
              label="Courier service"
              required
              options={providerOptions}
              description={
                isManual
                  ? "Book with any courier yourself and record the details here."
                  : "The shipment is booked with the courier and the AWB number is assigned automatically."
              }
            />
          ) : (
            <div className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Courier service</span>
              <span className="text-muted-foreground">
                Manual — book with any courier yourself and record the details here.
              </span>
            </div>
          )}
          {isManual ? (
            <FormTextField
              control={form.control}
              name="courierName"
              label="Courier name"
              required
              placeholder="e.g. DTDC, India Post, Hand delivery"
              maxLength={80}
            />
          ) : null}
        </div>

        <ServiceabilityCheck order={order} provider={provider} collectsCod={collectsCod} />

        {isManual ? (
          <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
            <FormTextField
              control={form.control}
              name="awbNumber"
              label="AWB / tracking number"
              optional
              maxLength={64}
              transform={(value) => value.toUpperCase()}
              description="Add it now or later. Adding it marks the shipment as Booked."
            />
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
          </div>
        ) : null}

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-sm font-medium">Package</legend>
          <div className="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-4">
            <FormNumberField control={form.control} name="weightGrams" label="Weight" suffix="g" required />
            <FormNumberField control={form.control} name="lengthCm" label="Length" suffix="cm" required />
            <FormNumberField control={form.control} name="widthCm" label="Width" suffix="cm" required />
            <FormNumberField control={form.control} name="heightCm" label="Height" suffix="cm" required />
          </div>
          <p className="text-xs text-muted-foreground">
            Pre-filled from your usual parcel (Settings → Parcels) for {totalUnits(order.items)} saree(s). Weigh and
            measure the packed parcel: couriers charge by what they measure.
          </p>
        </fieldset>

        <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
          <FormMoneyField
            control={form.control}
            name="actualCourierCost"
            label="Courier cost"
            optional
            emptyValue={null}
            description={
              <>
                What you pay the courier. The customer was charged{" "}
                {order.shippingCharge > 0 ? <Money value={order.shippingCharge} /> : "nothing"} for shipping.
              </>
            }
          />
          <FormDateField
            control={form.control}
            name="estimatedDeliveryDate"
            label="Estimated delivery date"
            optional
            min={today}
            emptyValue={null}
          />
        </div>
        <FormTextareaField
          control={form.control}
          name="deliveryNotes"
          label="Notes"
          optional
          rows={2}
          maxLength={2000}
        />

        <Callout tone={collectsCod ? "warning" : "neutral"}>
          {collectsCod ? (
            <>
              Cash on delivery: the courier will collect <strong>{formatINR(balanceDue)}</strong> (the balance due) from
              the customer.
            </>
          ) : order.paymentMode === "COD" ? (
            "This cash-on-delivery order is already fully paid, so it ships as prepaid — nothing to collect."
          ) : (
            "Prepaid order — the courier collects nothing on delivery."
          )}
        </Callout>
      </DialogFormBody>
      <DialogFormFooter>
        <FormActions
          control={form.control}
          submitLabel={isManual ? "Create shipment" : "Book with courier"}
          pendingLabel={isManual ? "Creating…" : "Booking…"}
          onCancel={onDone}
        />
      </DialogFormFooter>
    </form>
  );
}

function ServiceabilityCheck({
  order,
  provider,
  collectsCod,
}: {
  order: OrderDetailDto;
  provider: ShippingProvider;
  collectsCod: boolean;
}) {
  const pincode = order.shippingAddress.pincode;
  const inIndia = (order.shippingAddress.country || "India").trim().toLowerCase() === "india";
  const check = useMutation({
    mutationFn: (input: { provider: ShippingProvider }) =>
      apiGet<ServiceabilityResult>("/shipping/serviceability", {
        provider: input.provider,
        pincode,
        paymentMode: collectsCod ? "COD" : "PREPAID",
      }).then((result) => ({ provider: input.provider, result })),
  });
  if (!inIndia || !/^[1-9][0-9]{5}$/.test(pincode)) return null;
  const data = check.data && check.data.provider === provider ? check.data.result : null;
  const error = check.isError && check.variables?.provider === provider ? check.error : null;

  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="inline-flex items-center gap-2 text-sm">
          <MapPin className="size-4 text-muted-foreground" aria-hidden="true" />
          Delivering to PIN code <span className="font-medium tabular-nums">{pincode}</span>
          {order.shippingAddress.city ? (
            <span className="text-muted-foreground">({order.shippingAddress.city})</span>
          ) : null}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => check.mutate({ provider })}
          disabled={check.isPending}
          aria-busy={check.isPending || undefined}
        >
          {check.isPending ? <Spinner aria-hidden="true" /> : null}
          {check.isPending ? "Checking…" : "Check delivery"}
        </Button>
      </div>
      <div aria-live="polite">
        {data ? <ServiceabilityMessage result={data} pincode={pincode} collectsCod={collectsCod} /> : null}
        {error ? <Callout tone="danger">{getErrorMessage(error)}</Callout> : null}
      </div>
    </div>
  );
}

function ServiceabilityMessage({
  result,
  pincode,
  collectsCod,
}: {
  result: ServiceabilityResult;
  pincode: string;
  collectsCod: boolean;
}) {
  if (result.serviceable === null) {
    return (
      <Callout tone="neutral">
        {result.remarks ?? "Delivery to this PIN code cannot be verified here. Check with your courier."}
      </Callout>
    );
  }
  if (!result.serviceable) {
    return (
      <Callout tone="danger" title={`The courier does not deliver to ${pincode}.`}>
        {result.remarks ?? "Choose another courier or confirm the address with the customer."}
      </Callout>
    );
  }
  const codProblem = collectsCod && result.codAvailable === false;
  return (
    <Callout tone={codProblem ? "warning" : "success"} title={`The courier delivers to ${pincode}.`}>
      {collectsCod
        ? result.codAvailable === false
          ? "Cash on delivery is NOT available for this PIN code."
          : "Cash on delivery is available."
        : null}
      {result.remarks ? ` ${result.remarks}` : null}
    </Callout>
  );
}
