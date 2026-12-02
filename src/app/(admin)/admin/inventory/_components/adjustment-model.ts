/**
 * Stock adjustment form model (pure, client-safe): form values ↔ API body, validation with the
 * module's `stockAdjustmentSchema`, the live preview (same rules as the server, `planStockAdjustment`)
 * and plain-language copy for each adjustment kind. The server re-checks everything under a row lock.
 */
import { z } from "zod";

import { positiveIntSchema } from "@/lib/validation/common";
import {
  isAdjustmentAllowedWhenArchived,
  MAX_ADJUSTMENT_QUANTITY,
  planStockAdjustment,
  STOCK_ADJUSTMENT_KINDS,
  type StockAdjustmentKind,
  type StockAdjustmentPlan,
  type StockAdjustmentRequest,
  type StockBalances,
} from "@/modules/inventory/inventory.rules";
import { stockAdjustmentSchema, type StockAdjustmentInput } from "@/modules/inventory/inventory.schemas";
import type { StockAdjustmentResultDto } from "@/modules/inventory/inventory.types";

import { formatUnits } from "./inventory-format";

export { STOCK_ADJUSTMENT_KINDS, type StockAdjustmentKind };

export const ADJUST_DIRECTIONS = ["add", "remove"] as const;
export type AdjustDirection = (typeof ADJUST_DIRECTIONS)[number];

export interface AdjustmentFormValues {
  kind: StockAdjustmentKind;
  /** "Correct count" only: add units to or remove units from on hand. */
  direction: AdjustDirection;
  /** Units to add / remove / mark damaged / write off. Undefined when empty, NaN while the text is not a number. */
  quantity: number | undefined;
  /** "Physical count" only: sellable units counted. */
  countedQuantity: number | undefined;
  reason: string;
}

/** Form fields that can carry a validation message. */
export type AdjustmentField = "quantity" | "countedQuantity" | "reason";

export function emptyAdjustmentValues(kind: StockAdjustmentKind): AdjustmentFormValues {
  return { kind, direction: "add", quantity: undefined, countedQuantity: undefined, reason: "" };
}

/** The request body for the form values (validated separately). */
export function toAdjustmentPayload(values: AdjustmentFormValues): StockAdjustmentInput {
  const reason = values.reason.trim();
  const quantity = values.quantity as number;
  switch (values.kind) {
    case "replenish":
      return reason ? { kind: "replenish", quantity, reason } : { kind: "replenish", quantity };
    case "adjust":
      return { kind: "adjust", delta: values.direction === "remove" ? -quantity : quantity, reason };
    case "damage":
      return { kind: "damage", quantity, reason };
    case "write_off_damaged":
      return { kind: "write_off_damaged", quantity, reason };
    case "reconcile":
      return { kind: "reconcile", countedQuantity: values.countedQuantity as number, reason };
  }
}

/** Maps an API / schema issue path to the form field that shows it ("delta" is the signed quantity). */
export function mapAdjustmentIssuePath(path: string): AdjustmentField | null {
  const head = path.split(".")[0];
  if (head === "quantity" || head === "delta") return "quantity";
  if (head === "countedQuantity") return "countedQuantity";
  if (head === "reason") return "reason";
  return null;
}

const correctionQuantitySchema = positiveIntSchema(MAX_ADJUSTMENT_QUANTITY);

/**
 * Field messages for the form values, from the same Zod schema the API uses. The "Correct count"
 * quantity is checked as a positive number first so its messages talk about units, not signed deltas.
 */
export function validateAdjustmentValues(values: AdjustmentFormValues): { field: AdjustmentField; message: string }[] {
  const issues = new Map<AdjustmentField, string>();
  if (values.kind === "adjust") {
    const quantity = correctionQuantitySchema.safeParse(values.quantity);
    if (!quantity.success) issues.set("quantity", quantity.error.issues[0]?.message ?? "Enter how many units.");
  }
  if (ADJUSTMENT_KIND_COPY[values.kind].reasonRequired && values.reason.trim() === "") {
    issues.set("reason", "Enter a reason for this change.");
  }
  const parsed = stockAdjustmentSchema.safeParse(toAdjustmentPayload(values));
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = mapAdjustmentIssuePath(issue.path.map(String).join("."));
      if (field && !issues.has(field)) issues.set(field, issue.message);
    }
  }
  return [...issues].map(([field, message]) => ({ field, message }));
}

const numberOrEmpty = (value: unknown) => value === undefined || typeof value === "number";

/** React Hook Form schema: the shape of the form values, with all checks delegated to `validateAdjustmentValues`. */
export const adjustmentFormSchema = z
  .object({
    kind: z.enum(STOCK_ADJUSTMENT_KINDS),
    direction: z.enum(ADJUST_DIRECTIONS),
    quantity: z.custom<number | undefined>(numberOrEmpty),
    countedQuantity: z.custom<number | undefined>(numberOrEmpty),
    reason: z.string(),
  })
  .superRefine((values, ctx) => {
    for (const issue of validateAdjustmentValues(values)) {
      ctx.addIssue({ code: "custom", path: [issue.field], message: issue.message });
    }
  });

function isWholeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

/** The adjustment as a rules request, or null while the numbers are missing or not whole numbers. */
export function toAdjustmentRequest(values: AdjustmentFormValues): StockAdjustmentRequest | null {
  const { quantity, countedQuantity, reason } = values;
  switch (values.kind) {
    case "reconcile":
      return isWholeNumber(countedQuantity) && countedQuantity >= 0
        ? { kind: "reconcile", countedQuantity, reason }
        : null;
    case "adjust":
      if (!isWholeNumber(quantity) || quantity <= 0) return null;
      return { kind: "adjust", delta: values.direction === "remove" ? -quantity : quantity, reason };
    case "replenish":
      return isWholeNumber(quantity) && quantity > 0 ? { kind: "replenish", quantity, reason } : null;
    case "damage":
      return isWholeNumber(quantity) && quantity > 0 ? { kind: "damage", quantity, reason } : null;
    case "write_off_damaged":
      return isWholeNumber(quantity) && quantity > 0 ? { kind: "write_off_damaged", quantity, reason } : null;
  }
}

export type AdjustmentPreview =
  | { status: "incomplete" }
  | { status: "ok"; plan: StockAdjustmentPlan }
  | { status: "problem"; field: Exclude<AdjustmentField, "reason">; message: string };

/** What saving the form would do to the balances (or why it cannot be saved). */
export function previewAdjustment(balances: StockBalances, values: AdjustmentFormValues): AdjustmentPreview {
  const request = toAdjustmentRequest(values);
  if (!request) return { status: "incomplete" };
  const check = planStockAdjustment(balances, request);
  if (check.ok) return { status: "ok", plan: check.plan };
  if (check.problem === "invalid_quantity") return { status: "incomplete" };
  return {
    status: "problem",
    field: values.kind === "reconcile" ? "countedQuantity" : "quantity",
    message: check.message,
  };
}

/** Kinds that can be chosen for an item (archived items only allow counts and damaged write-offs). */
export function allowedAdjustmentKinds(isArchived: boolean): StockAdjustmentKind[] {
  return STOCK_ADJUSTMENT_KINDS.filter((kind) => !isArchived || isAdjustmentAllowedWhenArchived(kind));
}

export interface AdjustmentKindCopy {
  /** Tab label. */
  tab: string;
  title: string;
  description: string;
  quantityLabel: string;
  quantityDescription?: string;
  reasonPlaceholder: string;
  /** Replenishment is the only kind with an optional reason. */
  reasonRequired: boolean;
  submitLabel: string;
  pendingLabel: string;
}

export const ADJUSTMENT_KIND_COPY: Record<StockAdjustmentKind, AdjustmentKindCopy> = {
  replenish: {
    tab: "Add stock",
    title: "Add new stock",
    description:
      "Use this when new stock arrives, for example a delivery from your supplier or weaver. The units are added to on hand and can be sold straight away.",
    quantityLabel: "Units received",
    reasonPlaceholder: "For example: New delivery from the weaver",
    reasonRequired: false,
    submitLabel: "Add stock",
    pendingLabel: "Adding…",
  },
  adjust: {
    tab: "Correct count",
    title: "Correct the on-hand count",
    description:
      "Fix a small mistake in the number of units on hand, for example a saree that was counted twice or found later. Units reserved for orders cannot be removed.",
    quantityLabel: "Units",
    reasonPlaceholder: "For example: Found 2 sarees in the back room",
    reasonRequired: true,
    submitLabel: "Save correction",
    pendingLabel: "Saving…",
  },
  damage: {
    tab: "Mark damaged",
    title: "Mark units as damaged",
    description:
      "Move torn, stained or faded units out of sellable stock. They are kept under damaged and will not be sold. Only available units (not reserved for an order) can be marked damaged.",
    quantityLabel: "Damaged units",
    reasonPlaceholder: "For example: Water stain on the pallu",
    reasonRequired: true,
    submitLabel: "Mark as damaged",
    pendingLabel: "Saving…",
  },
  write_off_damaged: {
    tab: "Write off damaged",
    title: "Write off damaged units",
    description:
      "Remove damaged units from your records once they have been thrown away, given away or sent back to the supplier. On-hand and available stock do not change.",
    quantityLabel: "Units to write off",
    reasonPlaceholder: "For example: Sent back to the supplier",
    reasonRequired: true,
    submitLabel: "Write off",
    pendingLabel: "Saving…",
  },
  reconcile: {
    tab: "Physical count",
    title: "Record a physical count",
    description:
      "Count the sellable units on the shelf (leave out damaged units) and enter the total. On hand is set to your count.",
    quantityLabel: "Units counted",
    quantityDescription: "Include units waiting to be shipped for confirmed orders.",
    reasonPlaceholder: "For example: Monthly stock count",
    reasonRequired: true,
    submitLabel: "Save count",
    pendingLabel: "Saving…",
  },
};

/** Explains the physical-count limit: reserved units are still in the shop waiting to be shipped. */
export function reconcileLimitNote(reserved: number): string | null {
  if (reserved <= 0) return null;
  return `The count cannot be lower than the ${formatUnits(reserved)} ${reserved === 1 ? "unit" : "units"} reserved for confirmed orders — they are still in your shop waiting to be handed over. Cancel or ship those orders first if they are really gone.`;
}

/** Toast text for a saved adjustment, e.g. "On hand 10 → 15" or the server's note for a matching count. */
export function describeAdjustmentResult(result: StockAdjustmentResultDto): string {
  if (!result.movement) return result.note ?? "The count matches your records. Nothing needed to change.";
  const { stockBefore, stockAfter, damagedBefore, damagedAfter } = result.movement;
  const parts: string[] = [];
  if (stockBefore !== stockAfter) parts.push(`On hand ${formatUnits(stockBefore)} → ${formatUnits(stockAfter)}`);
  if (damagedBefore !== damagedAfter)
    parts.push(`Damaged ${formatUnits(damagedBefore)} → ${formatUnits(damagedAfter)}`);
  return parts.length > 0 ? parts.join(", ") : "Stock updated.";
}
