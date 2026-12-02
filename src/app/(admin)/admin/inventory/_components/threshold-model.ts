/**
 * Low-stock alert form model (pure, client-safe): an item uses either the shop default threshold or its
 * own number. Validation comes from the module's `lowStockThresholdSchema`.
 */
import { z } from "zod";

import { lowStockThresholdSchema, type LowStockThresholdInput } from "@/modules/inventory/inventory.schemas";
import type { InventoryRowDto } from "@/modules/inventory/inventory.types";

export const THRESHOLD_MODES = ["default", "custom"] as const;
export type ThresholdMode = (typeof THRESHOLD_MODES)[number];

export interface ThresholdFormValues {
  mode: ThresholdMode;
  /** The item's own threshold (custom mode). Undefined when empty, NaN while the text is not a number. */
  value: number | undefined;
}

export function thresholdDefaults(row: Pick<InventoryRowDto, "threshold">): ThresholdFormValues {
  return row.threshold === null ? { mode: "default", value: undefined } : { mode: "custom", value: row.threshold };
}

/** PATCH /inventory/{variantId} body: `null` = use the shop default. */
export function toThresholdPayload(values: ThresholdFormValues): LowStockThresholdInput {
  return { lowStockThreshold: values.mode === "default" ? null : (values.value as number) };
}

/** Message for the custom number, or null when the values can be saved. */
export function validateThresholdValues(values: ThresholdFormValues): string | null {
  if (values.mode === "default") return null;
  if (values.value === undefined) return "Enter a number of units, or use the shop default.";
  const parsed = lowStockThresholdSchema.safeParse(toThresholdPayload(values));
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? "Enter a whole number of units.");
}

export const thresholdFormSchema = z
  .object({
    mode: z.enum(THRESHOLD_MODES),
    value: z.custom<number | undefined>((value) => value === undefined || typeof value === "number"),
  })
  .superRefine((values, ctx) => {
    const message = validateThresholdValues(values);
    if (message) ctx.addIssue({ code: "custom", path: ["value"], message });
  });

/** True when saving would not change anything. */
export function isThresholdUnchanged(row: Pick<InventoryRowDto, "threshold">, values: ThresholdFormValues): boolean {
  const next = toThresholdPayload(values).lowStockThreshold;
  return next === row.threshold;
}
