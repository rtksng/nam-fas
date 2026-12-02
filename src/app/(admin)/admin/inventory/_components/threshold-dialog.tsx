"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import * as React from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";

import { FormActions } from "@/components/forms/form-actions";
import { FormErrorSummary } from "@/components/forms/form-error-summary";
import { FormNumberField } from "@/components/forms/numeric-fields";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldContent, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ROUTES } from "@/config/constants";
import { applyApiFieldErrors, getErrorMessage } from "@/lib/http/client";
import type { InventoryRowDto } from "@/modules/inventory/inventory.types";

import { invalidateStockQueries, patchLowStockThreshold } from "./inventory-api";
import { inventoryItemName, pluralUnits } from "./inventory-format";
import { InventoryItemHeader } from "./inventory-item-header";
import {
  isThresholdUnchanged,
  thresholdDefaults,
  thresholdFormSchema,
  toThresholdPayload,
  type ThresholdMode,
} from "./threshold-model";

export interface ThresholdDialogProps {
  item: InventoryRowDto | null;
  /** The shop's default low-stock threshold (settings). */
  defaultThreshold: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Edits an item's low-stock alert level: the shop default or its own number. */
export function ThresholdDialog({ item, defaultThreshold, open, onOpenChange }: ThresholdDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Low-stock alert</DialogTitle>
          <DialogDescription>
            An item is marked “Low stock” when the units available to sell drop to this number or below.
          </DialogDescription>
        </DialogHeader>
        {item ? (
          <ThresholdForm
            key={item.variantId}
            item={item}
            defaultThreshold={defaultThreshold}
            onDone={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ThresholdForm({
  item,
  defaultThreshold,
  onDone,
}: {
  item: InventoryRowDto;
  defaultThreshold: number;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const id = React.useId();
  const form = useForm({ resolver: zodResolver(thresholdFormSchema), defaultValues: thresholdDefaults(item) });
  const mode = useWatch({ control: form.control, name: "mode" });
  const mutation = useMutation({
    mutationFn: (lowStockThreshold: number | null) => patchLowStockThreshold(item.variantId, lowStockThreshold),
  });

  const onSubmit = form.handleSubmit(async (values) => {
    if (isThresholdUnchanged(item, values)) {
      onDone();
      return;
    }
    const { lowStockThreshold } = toThresholdPayload(values);
    try {
      const updated = await mutation.mutateAsync(lowStockThreshold);
      toast.success("Low-stock alert saved", {
        description:
          lowStockThreshold === null
            ? `${inventoryItemName(updated)} now uses the shop default (${pluralUnits(updated.effectiveThreshold)}).`
            : `${inventoryItemName(updated)} is marked low at ${pluralUnits(updated.effectiveThreshold)} or fewer.`,
      });
      await invalidateStockQueries(queryClient);
      onDone();
    } catch (error) {
      const applied = applyApiFieldErrors(form, error, {
        mapPath: (path) => (path === "lowStockThreshold" ? "value" : null),
      });
      if (!applied) {
        const message = getErrorMessage(error);
        form.setError("root.server", { type: "server", message });
        toast.error(message);
      }
    }
  });

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <InventoryItemHeader item={item} size="sm" className="rounded-lg border bg-muted/30 p-3" />
      <Controller
        control={form.control}
        name="mode"
        render={({ field }) => (
          <FieldSet>
            <FieldLegend variant="label">Alert level</FieldLegend>
            <RadioGroup
              name={field.name}
              value={field.value}
              onValueChange={(next) => {
                field.onChange(next as ThresholdMode);
                if (next === "custom" && form.getValues("value") === undefined) {
                  form.setValue("value", item.effectiveThreshold);
                }
                form.clearErrors("value");
              }}
            >
              <Field orientation="horizontal" className="rounded-lg border p-3">
                <RadioGroupItem id={`${id}-default`} value="default" />
                <FieldContent>
                  <FieldLabel htmlFor={`${id}-default`}>
                    Use the shop default ({pluralUnits(defaultThreshold)})
                  </FieldLabel>
                  <FieldDescription>
                    Follows the default in{" "}
                    <Link href={ROUTES.settings} className="underline underline-offset-4 hover:text-foreground">
                      Settings
                    </Link>{" "}
                    when it changes.
                  </FieldDescription>
                </FieldContent>
              </Field>
              <Field orientation="horizontal" className="rounded-lg border p-3">
                <RadioGroupItem id={`${id}-custom`} value="custom" />
                <FieldContent>
                  <FieldLabel htmlFor={`${id}-custom`}>Set a number for this item</FieldLabel>
                  <FieldDescription>Useful for best sellers that need restocking earlier.</FieldDescription>
                </FieldContent>
              </Field>
            </RadioGroup>
          </FieldSet>
        )}
      />
      {mode === "custom" ? (
        <FormNumberField
          control={form.control}
          name="value"
          label="Mark as low stock at"
          description="Enter 0 to turn the low-stock warning off for this item. Out of stock is always shown."
          required
          suffix="units or fewer"
          placeholder="5"
          requiredMessage="Enter a number of units, or use the shop default."
          className="[&_[data-slot=input-group]]:max-w-60"
        />
      ) : null}
      <FormErrorSummary control={form.control} />
      <FormActions control={form.control} submitLabel="Save alert" onCancel={onDone} />
    </form>
  );
}
