"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import * as React from "react";
import { useForm, useFormState, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { AddressFieldset } from "@/components/forms/address-fieldset";
import { FormCheckboxField } from "@/components/forms/choice-fields";
import { FormActions } from "@/components/forms/form-actions";
import { FormErrorSummary } from "@/components/forms/form-error-summary";
import { FormTextareaField } from "@/components/forms/text-field";
import { Separator } from "@/components/ui/separator";
import { apiSend } from "@/lib/http/client";
import { ORDER_NOTES_MAX, updateOrderSchema } from "@/modules/orders/orders.schemas";
import type { OrderDetailDto } from "@/modules/orders/orders.types";

import { Callout } from "./callout";
import { DialogFormBody, DialogFormFooter, FormDialog, reportSubmitError } from "./form-dialog";
import {
  addParseIssues,
  addressToFormValues,
  buildOrderUpdatePayload,
  type OrderEditFormValues,
} from "./order-detail-rules";
import { useOrderMutation } from "./use-order-data";

export type EditOrderMode = "addresses" | "notes";

const addressValuesSchema = z.object({
  name: z.string(),
  phone: z.string(),
  line1: z.string(),
  line2: z.string(),
  landmark: z.string(),
  city: z.string(),
  state: z.string(),
  pincode: z.string(),
  country: z.string(),
});

const notesSchema = z.string().max(ORDER_NOTES_MAX, { error: `Notes can be at most ${ORDER_NOTES_MAX} characters.` });

export interface EditOrderDialogProps {
  order: OrderDetailDto;
  mode: EditOrderMode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Edits what a confirmed order still allows: addresses and customer notes until it is handed over,
 * internal notes always (PATCH /orders/{id}). Pending orders are edited on the full edit page.
 */
export function EditOrderDialog({ order, mode, open, onOpenChange }: EditOrderDialogProps) {
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size={mode === "addresses" ? "xl" : "md"}
      title={mode === "addresses" ? `Edit order ${order.orderNumber}` : "Edit internal notes"}
      description={
        mode === "addresses"
          ? "Change the delivery details and notes. Items, prices and discounts can no longer be changed because the order is confirmed."
          : "Internal notes are only visible to you. Nothing else can be changed at this stage of the order."
      }
    >
      {(helpers) => (
        <EditOrderForm
          order={order}
          mode={mode}
          onBusyChange={helpers.setBusy}
          onDone={helpers.close}
          onCancel={helpers.close}
        />
      )}
    </FormDialog>
  );
}

function EditOrderForm({
  order,
  mode,
  onBusyChange,
  onDone,
  onCancel,
}: {
  order: OrderDetailDto;
  mode: EditOrderMode;
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  const editability = React.useMemo(
    () => ({
      addresses: mode === "addresses" && order.editability.addresses,
      internalNotes: order.editability.internalNotes,
    }),
    [mode, order.editability.addresses, order.editability.internalNotes],
  );
  const schema = React.useMemo(
    () =>
      z
        .object({
          shippingAddress: addressValuesSchema,
          billingSameAsShipping: z.boolean(),
          billingAddress: addressValuesSchema,
          customerNotes: notesSchema,
          internalNotes: notesSchema,
        })
        .superRefine((values, ctx) => {
          // The API schema is the single source of truth: validate exactly what will be sent.
          const result = updateOrderSchema.safeParse(buildOrderUpdatePayload(values, editability));
          if (!result.success) addParseIssues(ctx, result.error.issues);
        }),
    [editability],
  );

  const form = useForm<OrderEditFormValues>({
    resolver: zodResolver(schema),
    mode: "onTouched",
    defaultValues: {
      shippingAddress: addressToFormValues(order.shippingAddress),
      billingSameAsShipping: order.billingAddress === null,
      billingAddress: addressToFormValues(order.billingAddress ?? order.shippingAddress),
      customerNotes: order.customerNotes ?? "",
      internalNotes: order.internalNotes ?? "",
    },
  });
  const { isDirty } = useFormState({ control: form.control });
  const billingSame = useWatch({ control: form.control, name: "billingSameAsShipping" });

  const mutation = useOrderMutation(order.id, (values: OrderEditFormValues) =>
    apiSend<OrderDetailDto>("PATCH", `/orders/${order.id}`, buildOrderUpdatePayload(values, editability)),
  );

  const onSubmit = form.handleSubmit(async (values) => {
    onBusyChange(true);
    try {
      await mutation.mutateAsync(values);
      toast.success(mode === "addresses" ? "Order details saved." : "Internal notes saved.");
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
        <FormErrorSummary
          control={form.control}
          fieldLabels={{
            "shippingAddress.name": "Shipping recipient name",
            "shippingAddress.phone": "Shipping phone",
            "shippingAddress.line1": "Shipping address line 1",
            "shippingAddress.city": "Shipping city",
            "shippingAddress.state": "Shipping state",
            "shippingAddress.pincode": "Shipping PIN code",
            "billingAddress.name": "Billing name",
            "billingAddress.phone": "Billing phone",
            "billingAddress.line1": "Billing address line 1",
            "billingAddress.city": "Billing city",
            "billingAddress.state": "Billing state",
            "billingAddress.pincode": "Billing PIN code",
          }}
        />
        {mode === "addresses" ? (
          <>
            {order.activeShipment ? (
              <Callout tone="warning">
                A shipment already exists for this order. If you change the shipping address, also tell the courier —
                the booked parcel keeps the old address.
              </Callout>
            ) : null}
            <AddressFieldset control={form.control} namePrefix="shippingAddress" legend="Shipping address" />
            <Separator />
            <FormCheckboxField
              control={form.control}
              name="billingSameAsShipping"
              label="Billing address is the same as the shipping address"
            />
            {billingSame ? null : (
              <AddressFieldset
                control={form.control}
                namePrefix="billingAddress"
                legend="Billing address"
                description="Printed on the invoice."
              />
            )}
            <Separator />
            <FormTextareaField
              control={form.control}
              name="customerNotes"
              label="Customer notes"
              description="Printed on the packing slip."
              optional
              rows={3}
              maxLength={ORDER_NOTES_MAX}
            />
          </>
        ) : null}
        <FormTextareaField
          control={form.control}
          name="internalNotes"
          label="Internal notes"
          description="Only visible to you — never printed."
          optional
          rows={mode === "addresses" ? 3 : 5}
          maxLength={ORDER_NOTES_MAX}
        />
      </DialogFormBody>
      <DialogFormFooter>
        <FormActions
          control={form.control}
          submitLabel="Save changes"
          pendingLabel="Saving…"
          onCancel={onCancel}
          disabled={!isDirty}
        />
      </DialogFormFooter>
    </form>
  );
}
