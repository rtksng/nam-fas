"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import * as React from "react";
import { useForm, useFormState, useWatch, type Control } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { FormCheckboxField } from "@/components/forms/choice-fields";
import { FormActions } from "@/components/forms/form-actions";
import { FormNumberField } from "@/components/forms/numeric-fields";
import { FormTextareaField } from "@/components/forms/text-field";
import { RETURN_TYPE_LABELS } from "@/components/shared/labels";
import { useIdempotencyKey } from "@/hooks/use-idempotency-key";
import { apiSend } from "@/lib/http/client";
import { ORDER_NOTES_MAX, reasonSchema } from "@/modules/orders/orders.schemas";
import type { OrderDetailDto, OrderItemDto, OrderReturnResultDto } from "@/modules/orders/orders.types";

import { Callout } from "./callout";
import { DialogFormBody, DialogFormFooter, FormDialog, FormServerError, reportSubmitError } from "./form-dialog";
import {
  buildCreateReturnPayload,
  inspectionSummary,
  itemTitle,
  plural,
  returnFormLines,
  validateReturnLines,
  type CreateReturnFormValues,
} from "./order-detail-rules";
import { useOrderMutation } from "./use-order-data";

export type ReturnKind = "CUSTOMER_RETURN" | "RTO";

const NOTHING_SELECTED = "Enter how many units of at least one item are being returned.";

export interface RecordReturnDialogProps {
  order: OrderDetailDto;
  type: ReturnKind;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Records a customer return or a return to origin: POST /orders/{id}/returns. */
export function RecordReturnDialog({ order, type, open, onOpenChange }: RecordReturnDialogProps) {
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="xl"
      title={type === "RTO" ? "Record return to origin" : "Record customer return"}
      description={
        type === "RTO"
          ? "The courier is bringing the parcel back to you. Choose the items in the returned parcel."
          : "The customer is sending items back. Choose the items and how many units."
      }
    >
      {(helpers) => (
        <RecordReturnForm key={type} order={order} type={type} onBusyChange={helpers.setBusy} onDone={helpers.close} />
      )}
    </FormDialog>
  );
}

function RecordReturnForm({
  order,
  type,
  onBusyChange,
  onDone,
}: {
  order: OrderDetailDto;
  type: ReturnKind;
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
}) {
  const idempotency = useIdempotencyKey();
  // Rows and form lines come from the same snapshot (taken when the dialog opened): a refreshed order
  // with different returnable items would otherwise shift the rows against the entered quantities.
  const [items] = React.useState(() => order.items.filter((item) => item.returnableQuantity > 0));
  const returnable = React.useMemo(() => new Map(items.map((item) => [item.id, item.returnableQuantity])), [items]);

  const schema = React.useMemo(
    () =>
      z
        .object({
          reason: z.string(),
          notes: z.string().max(ORDER_NOTES_MAX, { error: `Notes can be at most ${ORDER_NOTES_MAX} characters.` }),
          receiveNow: z.boolean(),
          // NaN (unreadable input) is checked below, so hidden fields can never block the form unseen.
          lines: z.array(
            z.object({
              orderItemId: z.string(),
              quantity: z.number().or(z.nan()).optional(),
              damaged: z.number().or(z.nan()).optional(),
            }),
          ),
        })
        .superRefine((values, ctx) => {
          const reason = reasonSchema.safeParse(values.reason);
          if (!reason.success) {
            ctx.addIssue({
              code: "custom",
              path: ["reason"],
              message: reason.error.issues[0]?.message ?? "Enter a reason.",
            });
          }
          const { issues, nothingSelected } = validateReturnLines(values.lines, returnable, values.receiveNow);
          for (const issue of issues) {
            ctx.addIssue({ code: "custom", path: ["lines", issue.index, issue.field], message: issue.message });
          }
          if (nothingSelected && issues.length === 0) {
            ctx.addIssue({ code: "custom", path: ["root", "lines"], message: NOTHING_SELECTED });
          }
        }),
    [returnable],
  );

  const form = useForm<CreateReturnFormValues>({
    resolver: zodResolver(schema),
    mode: "onTouched",
    defaultValues: { reason: "", notes: "", receiveNow: false, lines: returnFormLines(items, type) },
  });
  const receiveNow = useWatch({ control: form.control, name: "receiveNow" });
  const lines = useWatch({ control: form.control, name: "lines" });
  const { submitCount } = useFormState({ control: form.control });
  const nothingSelected = !(lines ?? []).some((line) => typeof line?.quantity === "number" && line.quantity > 0);

  const mutation = useOrderMutation(order.id, (values: CreateReturnFormValues) =>
    apiSend<OrderReturnResultDto>("POST", `/orders/${order.id}/returns`, buildCreateReturnPayload(type, values), {
      idempotencyKey: idempotency.key,
    }),
  );

  const onSubmit = form.handleSubmit(async (values) => {
    onBusyChange(true);
    try {
      const result = await mutation.mutateAsync(values);
      const received = result.status === "RECEIVED";
      toast.success(`${RETURN_TYPE_LABELS[type]} recorded.`, {
        description: received
          ? `${inspectionSummary(result.items)}.${result.orderStatus === "RETURNED" ? " The order is now marked as returned." : ""}`
          : "Use “Receive & inspect” when the parcel arrives to restore stock.",
      });
      idempotency.reset();
      onBusyChange(false);
      onDone();
    } catch (error) {
      onBusyChange(false);
      reportSubmitError(form, error, {
        renewKey: idempotency.reset,
        // Server paths refer to the selected items only; show those messages at form level.
        mapPath: (path) => (path === "reason" || path === "notes" ? path : null),
      });
    }
  });

  function selectAll() {
    items.forEach((item, index) => {
      form.setValue(`lines.${index}.quantity`, item.returnableQuantity, {
        shouldDirty: true,
        shouldValidate: submitCount > 0,
      });
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
      <DialogFormBody>
        <FormServerError control={form.control} />
        <Callout tone="info">
          Stock is restored only when the parcel is received and inspected. Units you mark as damaged are recorded
          separately and never become sellable again. Refunds are recorded separately in Payments.
        </Callout>

        <fieldset className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <legend className="text-sm font-medium">Items being returned</legend>
            <button
              type="button"
              onClick={selectAll}
              className="text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              Return all units
            </button>
          </div>
          {submitCount > 0 && nothingSelected ? (
            <p role="alert" className="text-sm text-destructive">
              {NOTHING_SELECTED}
            </p>
          ) : null}
          <ul className="flex flex-col divide-y rounded-lg border">
            {items.map((item, index) => (
              <ReturnLineRow
                key={item.id}
                control={form.control}
                index={index}
                item={item}
                receiveNow={receiveNow}
                quantity={lines?.[index]?.quantity}
                damaged={lines?.[index]?.damaged}
              />
            ))}
          </ul>
        </fieldset>

        <FormTextareaField
          control={form.control}
          name="reason"
          label="Reason"
          required
          rows={2}
          maxLength={500}
          placeholder={type === "RTO" ? "e.g. Customer refused the parcel" : "e.g. Colour different from the photo"}
        />
        <FormTextareaField
          control={form.control}
          name="notes"
          label="Notes"
          optional
          rows={2}
          maxLength={ORDER_NOTES_MAX}
        />

        <FormCheckboxField
          control={form.control}
          name="receiveNow"
          label="The parcel has arrived and I have inspected it now"
          description="Records the inspection immediately: good units go back to stock, damaged units are recorded as damaged."
        />
      </DialogFormBody>
      <DialogFormFooter>
        <FormActions
          control={form.control}
          submitLabel={receiveNow ? "Record and restock" : "Record return"}
          pendingLabel="Recording…"
          onCancel={onDone}
        />
      </DialogFormFooter>
    </form>
  );
}

function ReturnLineRow({
  control,
  index,
  item,
  receiveNow,
  quantity,
  damaged,
}: {
  control: Control<CreateReturnFormValues>;
  index: number;
  item: OrderItemDto;
  receiveNow: boolean;
  quantity: number | undefined;
  damaged: number | undefined;
}) {
  const selected = typeof quantity === "number" && quantity > 0;
  const restocked =
    selected && typeof damaged === "number" && Number.isInteger(damaged) && damaged >= 0 && damaged <= quantity
      ? quantity - damaged
      : null;
  return (
    <li className="flex flex-col gap-3 p-3">
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-medium">{itemTitle(item)}</span>
        <span className="text-xs text-muted-foreground">
          SKU {item.sku} · ordered {item.quantity} · {plural(item.returnableQuantity, "unit")} can be returned
        </span>
      </div>
      <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-3">
        <FormNumberField
          control={control}
          name={`lines.${index}.quantity`}
          label="Units returned"
          suffix={`of ${item.returnableQuantity}`}
          requiredMessage="Enter a number (0 if not returned)."
        />
        {receiveNow && selected ? (
          <>
            <FormNumberField
              control={control}
              name={`lines.${index}.damaged`}
              label="Damaged units"
              requiredMessage="Enter the number of damaged units (0 if none)."
            />
            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium">Back to stock</span>
              <span className="flex h-9 items-center text-sm tabular-nums" aria-live="polite">
                {restocked === null ? "—" : plural(restocked, "unit")}
              </span>
            </div>
          </>
        ) : null}
      </div>
    </li>
  );
}
