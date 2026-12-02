"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { Controller, useForm, useWatch, type Control } from "react-hook-form";
import { toast } from "sonner";

import { FormActions } from "@/components/forms/form-actions";
import { FormErrorSummary } from "@/components/forms/form-error-summary";
import { FormNumberField } from "@/components/forms/numeric-fields";
import { FormTextareaField } from "@/components/forms/text-field";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Field, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useIdempotencyKey } from "@/hooks/use-idempotency-key";
import { applyApiFieldErrors, getErrorMessage, isApiError } from "@/lib/http/client";
import { cn } from "@/lib/utils";
import type { StockAdjustmentInput } from "@/modules/inventory/inventory.schemas";
import type { InventoryRowDto, StockAdjustmentResultDto } from "@/modules/inventory/inventory.types";

import {
  ADJUSTMENT_KIND_COPY,
  adjustmentFormSchema,
  allowedAdjustmentKinds,
  describeAdjustmentResult,
  emptyAdjustmentValues,
  mapAdjustmentIssuePath,
  previewAdjustment,
  reconcileLimitNote,
  STOCK_ADJUSTMENT_KINDS,
  toAdjustmentPayload,
  type AdjustDirection,
  type AdjustmentFormValues,
  type AdjustmentPreview,
  type StockAdjustmentKind,
} from "./adjustment-model";
import { invalidateStockQueries, postStockAdjustment } from "./inventory-api";
import { balancesOf, formatUnits, inventoryItemName, pluralUnits } from "./inventory-format";
import { Notice } from "./notice";
import { StockBalanceGrid } from "./stock-balances";

const SUCCESS_TITLES: Record<StockAdjustmentKind, string> = {
  replenish: "Stock added",
  adjust: "Stock count corrected",
  damage: "Units marked as damaged",
  write_off_damaged: "Damaged units written off",
  reconcile: "Physical count saved",
};

const KEY_REUSED_MESSAGE =
  "This change may already have been saved. Check the stock numbers and the recent movements before trying again.";

export interface StockAdjustmentFormProps {
  /** The item with its current balances, fresh from the server. Key the form by `variantId`. */
  item: InventoryRowDto;
  /** "page": fields and preview side by side on wide screens; "dialog": stacked. */
  layout?: "page" | "dialog";
  /** Called after the adjustment is saved (queries are already invalidated). */
  onSuccess?: (result: StockAdjustmentResultDto) => void;
  /** Called when a valid change is sent, e.g. to hide the result of the previous change. */
  onSubmitStart?: () => void;
  /** Shows a Cancel button (e.g. to close a dialog). */
  onCancel?: () => void;
  className?: string;
}

/**
 * Records a stock adjustment for one item: a tab per kind (add stock, correct count, mark damaged, write
 * off damaged, physical count), each with a plain explanation and a live preview of the balances.
 */
export function StockAdjustmentForm({
  item,
  layout = "page",
  onSuccess,
  onSubmitStart,
  onCancel,
  className,
}: StockAdjustmentFormProps) {
  const queryClient = useQueryClient();
  const allowedKinds = allowedAdjustmentKinds(item.isArchived);
  const initialKind: StockAdjustmentKind = item.isArchived ? "reconcile" : "replenish";
  const form = useForm({
    resolver: zodResolver(adjustmentFormSchema),
    defaultValues: emptyAdjustmentValues(initialKind),
    mode: "onTouched",
  });
  const idempotency = useIdempotencyKey();
  const mutation = useMutation({
    mutationFn: ({ body, key }: { body: StockAdjustmentInput; key: string }) =>
      postStockAdjustment(item.variantId, body, key),
  });
  // A write-off cannot be undone: it is saved only after a confirmation. The values (and the damaged count
  // when it was asked) stay set while the dialog closes, so its text does not change during the animation.
  const [writeOff, setWriteOff] = React.useState<{
    open: boolean;
    values: AdjustmentFormValues | null;
    damagedBefore: number;
  }>({ open: false, values: null, damagedBefore: 0 });

  const [kind, direction, quantity, countedQuantity, reason] = useWatch({
    control: form.control,
    name: ["kind", "direction", "quantity", "countedQuantity", "reason"],
  });
  const balances = balancesOf(item);
  const values: AdjustmentFormValues = { kind, direction, quantity, countedQuantity, reason };
  const preview = previewAdjustment(balances, values);
  const copy = ADJUSTMENT_KIND_COPY[kind];

  function switchKind(next: string) {
    const nextKind = STOCK_ADJUSTMENT_KINDS.find((candidate) => candidate === next);
    if (!nextKind || !allowedKinds.includes(nextKind) || nextKind === kind) return;
    form.reset(emptyAdjustmentValues(nextKind));
  }

  function handleError(error: unknown) {
    if (isApiError(error, "IDEMPOTENCY_KEY_REUSED")) {
      idempotency.reset();
      void invalidateStockQueries(queryClient);
      form.setError("root.server", { type: "server", message: KEY_REUSED_MESSAGE });
      toast.error(KEY_REUSED_MESSAGE);
      return;
    }
    if (
      isApiError(error, "INSUFFICIENT_STOCK") ||
      isApiError(error, "BUSINESS_RULE_VIOLATION") ||
      isApiError(error, "NOT_FOUND")
    ) {
      // The stock (or the item) changed since this page loaded: show the server's reason and fresh numbers.
      void invalidateStockQueries(queryClient);
      const message = getErrorMessage(error);
      form.setError("root.server", {
        type: "server",
        message: `${message} The stock numbers on this page have been refreshed.`,
      });
      toast.error("The stock was not changed", { description: message });
      return;
    }
    if (applyApiFieldErrors(form, error, { mapPath: mapAdjustmentIssuePath })) return;
    const message = getErrorMessage(error);
    form.setError("root.server", { type: "server", message });
    toast.error(message);
  }

  async function save(submitted: AdjustmentFormValues) {
    onSubmitStart?.();
    try {
      const result = await mutation.mutateAsync({ body: toAdjustmentPayload(submitted), key: idempotency.key });
      idempotency.reset();
      form.reset(emptyAdjustmentValues(submitted.kind));
      toast.success(SUCCESS_TITLES[submitted.kind], { description: describeAdjustmentResult(result) });
      await invalidateStockQueries(queryClient);
      onSuccess?.(result);
    } catch (error) {
      handleError(error);
    }
  }

  const onSubmit = form.handleSubmit(async (submitted) => {
    const check = previewAdjustment(balances, submitted);
    if (check.status === "problem") {
      form.setError(check.field, { type: "stock", message: check.message }, { shouldFocus: true });
      return;
    }
    if (submitted.kind === "write_off_damaged") {
      setWriteOff({ open: true, values: submitted, damagedBefore: balances.damaged });
      return;
    }
    await save(submitted);
  });

  const writeOffUnits = writeOff.values?.quantity ?? 0;

  return (
    <form onSubmit={onSubmit} noValidate className={cn("flex flex-col gap-4", className)}>
      {item.isArchived ? (
        <Notice tone="warning" title="This item is archived">
          You can only record a physical count or write off damaged units until the product is restored.
        </Notice>
      ) : null}
      <Tabs value={kind} onValueChange={switchKind} className="gap-4">
        <TabsList
          aria-label="Type of stock change"
          className="h-auto w-full flex-wrap justify-start gap-1 group-data-horizontal/tabs:h-auto sm:w-fit"
        >
          {STOCK_ADJUSTMENT_KINDS.map((option) => (
            <TabsTrigger
              key={option}
              value={option}
              disabled={!allowedKinds.includes(option)}
              className="h-8 flex-none px-3"
            >
              {ADJUSTMENT_KIND_COPY[option].tab}
            </TabsTrigger>
          ))}
        </TabsList>
        {STOCK_ADJUSTMENT_KINDS.map((option) => (
          <TabsContent key={option} value={option}>
            {option === kind ? (
              <div
                className={cn(
                  "grid gap-6",
                  layout === "page" && "lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] lg:items-start",
                )}
              >
                <div className="flex flex-col gap-5">
                  <div className="flex flex-col gap-1">
                    <h3 className="text-base font-semibold text-foreground">{copy.title}</h3>
                    <p className="text-sm text-muted-foreground">{copy.description}</p>
                  </div>
                  {kind === "adjust" ? <DirectionField control={form.control} /> : null}
                  {kind === "reconcile" ? (
                    <>
                      <FormNumberField
                        control={form.control}
                        name="countedQuantity"
                        label={copy.quantityLabel}
                        description={copy.quantityDescription}
                        required
                        suffix="units"
                        requiredMessage="Enter the number of units you counted."
                        className="[&_[data-slot=input-group]]:max-w-48"
                      />
                      {reconcileLimitNote(balances.reserved) ? (
                        <Notice tone="info">{reconcileLimitNote(balances.reserved)}</Notice>
                      ) : null}
                    </>
                  ) : (
                    <FormNumberField
                      control={form.control}
                      name="quantity"
                      label={copy.quantityLabel}
                      description={quantityHint(kind, direction, item)}
                      required
                      suffix="units"
                      requiredMessage="Enter how many units."
                      className="[&_[data-slot=input-group]]:max-w-48"
                    />
                  )}
                  <FormTextareaField
                    control={form.control}
                    name="reason"
                    label="Reason"
                    description="Saved in the movement history so you can see later why the stock changed."
                    required={copy.reasonRequired}
                    optional={!copy.reasonRequired}
                    placeholder={copy.reasonPlaceholder}
                    maxLength={500}
                    rows={2}
                  />
                </div>
                <AdjustmentPreviewPanel preview={preview} item={item} layout={layout} />
              </div>
            ) : null}
          </TabsContent>
        ))}
      </Tabs>
      <FormErrorSummary control={form.control} />
      <FormActions
        control={form.control}
        isPending={mutation.isPending}
        submitLabel={copy.submitLabel}
        pendingLabel={copy.pendingLabel}
        onCancel={onCancel}
        disabled={preview.status === "problem"}
      />
      {/* Rendered in a portal: its buttons are outside the <form> element and never submit it. */}
      <ConfirmDialog
        open={writeOff.open}
        onOpenChange={(open) => setWriteOff((state) => ({ ...state, open }))}
        title="Write off damaged units?"
        description={`${pluralUnits(writeOffUnits)} of ${inventoryItemName(item)} will be removed from your records for good. This cannot be undone.`}
        destructive
        confirmLabel="Write off"
        pendingLabel="Writing off…"
        onConfirm={async () => {
          if (writeOff.values) await save(writeOff.values);
        }}
      >
        <p className="text-sm text-muted-foreground">
          Damaged units: {formatUnits(writeOff.damagedBefore)} →{" "}
          {formatUnits(Math.max(0, writeOff.damagedBefore - writeOffUnits))}. On hand and available stock stay the same.
        </p>
      </ConfirmDialog>
    </form>
  );
}

function quantityHint(
  kind: StockAdjustmentKind,
  direction: AdjustDirection,
  item: InventoryRowDto,
): string | undefined {
  const available = Math.max(0, item.available);
  if (kind === "damage") {
    return available > 0
      ? `Up to ${pluralUnits(available)} can be marked damaged.`
      : "No units are available right now.";
  }
  if (kind === "write_off_damaged") {
    return item.damaged > 0 ? `${pluralUnits(item.damaged)} marked damaged.` : "No damaged units are recorded.";
  }
  if (kind === "adjust" && direction === "remove") {
    return `Up to ${pluralUnits(available)} can be removed. Units reserved for orders stay.`;
  }
  return undefined;
}

function DirectionField({ control }: { control: Control<AdjustmentFormValues> }) {
  const id = React.useId();
  return (
    <Controller
      control={control}
      name="direction"
      render={({ field }) => (
        <FieldSet>
          <FieldLegend variant="label">Add or remove units?</FieldLegend>
          <RadioGroup
            name={field.name}
            value={field.value}
            onValueChange={(next) => field.onChange(next as AdjustDirection)}
            className="flex flex-col gap-2 sm:flex-row sm:gap-3"
          >
            <Field orientation="horizontal" className="w-auto rounded-lg border px-3 py-2">
              <RadioGroupItem id={`${id}-add`} value="add" />
              <FieldLabel htmlFor={`${id}-add`} className="font-normal">
                Add units to on hand
              </FieldLabel>
            </Field>
            <Field orientation="horizontal" className="w-auto rounded-lg border px-3 py-2">
              <RadioGroupItem id={`${id}-remove`} value="remove" />
              <FieldLabel htmlFor={`${id}-remove`} className="font-normal">
                Remove units from on hand
              </FieldLabel>
            </Field>
          </RadioGroup>
        </FieldSet>
      )}
    />
  );
}

function AdjustmentPreviewPanel({
  preview,
  item,
  layout,
}: {
  preview: AdjustmentPreview;
  item: InventoryRowDto;
  layout: "page" | "dialog";
}) {
  const balances = balancesOf(item);
  const showsResult = preview.status === "ok" && preview.plan.movementType !== null;
  return (
    <section
      aria-labelledby="adjustment-preview-title"
      aria-live="polite"
      className="flex flex-col gap-3 rounded-xl border bg-muted/30 p-4"
    >
      <h3 id="adjustment-preview-title" className="text-sm font-semibold text-foreground">
        {showsResult ? "Stock after saving" : "Stock now"}
      </h3>
      {preview.status === "problem" ? (
        <Notice tone="error" title="This change can't be saved">
          {preview.message}
        </Notice>
      ) : null}
      {preview.status === "incomplete" ? (
        <p className="text-sm text-muted-foreground">Enter the number of units to see how the stock will change.</p>
      ) : null}
      {preview.status === "ok" && preview.plan.movementType === null ? (
        <Notice tone="info">
          Your count matches the records, so the stock stays the same. Saving notes today as the date of the last count.
        </Notice>
      ) : null}
      <StockBalanceGrid
        balances={balances}
        after={preview.status === "ok" ? preview.plan.after : null}
        className={layout === "page" ? "lg:grid-cols-2" : undefined}
      />
    </section>
  );
}
