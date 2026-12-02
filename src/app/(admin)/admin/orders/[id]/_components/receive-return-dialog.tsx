"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import * as React from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { FormActions } from "@/components/forms/form-actions";
import { FormNumberField } from "@/components/forms/numeric-fields";
import { FormTextareaField } from "@/components/forms/text-field";
import { useIdempotencyKey } from "@/hooks/use-idempotency-key";
import { apiSend } from "@/lib/http/client";
import { ORDER_NOTES_MAX } from "@/modules/orders/orders.schemas";
import type { OrderReturnDto, OrderReturnResultDto } from "@/modules/orders/orders.types";

import { Callout } from "./callout";
import { DialogFormBody, DialogFormFooter, FormDialog, FormServerError, reportSubmitError } from "./form-dialog";
import {
  buildReceivePayload,
  inspectionSummary,
  itemTitle,
  plural,
  type ReceiveFormValues,
} from "./order-detail-rules";
import { useOrderMutation } from "./use-order-data";

export interface ReceiveReturnDialogProps {
  orderId: string;
  record: OrderReturnDto | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Records the inspection of a returned parcel: POST /orders/{id}/returns/{returnId}/receive. */
export function ReceiveReturnDialog({ orderId, record, open, onOpenChange }: ReceiveReturnDialogProps) {
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Receive and inspect return"
      description="Check every returned unit. Good units go back to available stock; damaged units are recorded as damaged and never sold."
    >
      {(helpers) =>
        record ? (
          // Keyed by return: reopening quickly for another return never keeps the previous inspection.
          <ReceiveReturnForm
            key={record.id}
            orderId={orderId}
            record={record}
            onBusyChange={helpers.setBusy}
            onDone={helpers.close}
          />
        ) : null
      }
    </FormDialog>
  );
}

function ReceiveReturnForm({
  orderId,
  record,
  onBusyChange,
  onDone,
}: {
  orderId: string;
  record: OrderReturnDto;
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
}) {
  const idempotency = useIdempotencyKey();
  const schema = React.useMemo(
    () =>
      z
        .object({
          notes: z.string().max(ORDER_NOTES_MAX, { error: `Notes can be at most ${ORDER_NOTES_MAX} characters.` }),
          lines: z.array(
            z.object({ orderItemId: z.string(), quantity: z.number(), damaged: z.number().or(z.nan()).optional() }),
          ),
        })
        .superRefine((values, ctx) => {
          values.lines.forEach((line, index) => {
            const damaged = line.damaged;
            if (typeof damaged !== "number" || !Number.isInteger(damaged) || damaged < 0) {
              ctx.addIssue({
                code: "custom",
                path: ["lines", index, "damaged"],
                message: "Enter the number of damaged units (0 if none).",
              });
            } else if (damaged > line.quantity) {
              ctx.addIssue({
                code: "custom",
                path: ["lines", index, "damaged"],
                message: `At most ${plural(line.quantity, "unit")} can be damaged.`,
              });
            }
          });
        }),
    [],
  );
  const form = useForm<ReceiveFormValues>({
    resolver: zodResolver(schema),
    mode: "onTouched",
    defaultValues: {
      notes: "",
      lines: record.items.map((item) => ({ orderItemId: item.orderItemId, quantity: item.quantity, damaged: 0 })),
    },
  });
  const lines = useWatch({ control: form.control, name: "lines" });

  const mutation = useOrderMutation(orderId, (values: ReceiveFormValues) =>
    apiSend<OrderReturnResultDto>(
      "POST",
      `/orders/${orderId}/returns/${record.id}/receive`,
      buildReceivePayload(values),
      {
        idempotencyKey: idempotency.key,
      },
    ),
  );

  const onSubmit = form.handleSubmit(async (values) => {
    onBusyChange(true);
    try {
      const result = await mutation.mutateAsync(values);
      toast.success("Return received.", {
        description: `${inspectionSummary(result.items)}.${result.orderStatus === "RETURNED" ? " The order is now marked as returned." : ""}`,
      });
      idempotency.reset();
      onBusyChange(false);
      onDone();
    } catch (error) {
      onBusyChange(false);
      reportSubmitError(form, error, {
        renewKey: idempotency.reset,
        mapPath: (path) => (path === "notes" ? path : null),
      });
    }
  });

  return (
    <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
      <DialogFormBody>
        <FormServerError control={form.control} />
        <ul className="flex flex-col divide-y rounded-lg border">
          {record.items.map((item, index) => {
            const damaged = lines?.[index]?.damaged;
            const restocked =
              typeof damaged === "number" && Number.isInteger(damaged) && damaged >= 0 && damaged <= item.quantity
                ? item.quantity - damaged
                : null;
            return (
              <li key={item.id} className="flex flex-col gap-3 p-3">
                <div className="flex flex-col gap-0.5">
                  <span className="text-sm font-medium">{itemTitle(item)}</span>
                  <span className="text-xs text-muted-foreground">
                    SKU {item.sku} · {plural(item.quantity, "unit")} returned
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-x-4">
                  <FormNumberField
                    control={form.control}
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
                </div>
              </li>
            );
          })}
        </ul>
        <Callout tone="neutral">
          Damaged units are added to damaged stock (never sellable). Record any refund separately in Payments.
        </Callout>
        <FormTextareaField
          control={form.control}
          name="notes"
          label="Inspection notes"
          optional
          rows={2}
          maxLength={ORDER_NOTES_MAX}
        />
      </DialogFormBody>
      <DialogFormFooter>
        <FormActions
          control={form.control}
          submitLabel="Receive and restock"
          pendingLabel="Saving…"
          onCancel={onDone}
        />
      </DialogFormFooter>
    </form>
  );
}
