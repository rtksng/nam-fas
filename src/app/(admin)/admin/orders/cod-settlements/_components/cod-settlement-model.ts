/**
 * COD settlements page model (pure, client-safe): status filter, remittance form validation and the
 * PATCH /payments/cod-settlements/{id} body. Amounts are integer paise; the server derives the status.
 */
import { z } from "zod";

import { MONEY_LIMITS } from "@/config/constants";
import { formatINR } from "@/lib/money";
import { paiseSchema } from "@/lib/validation/common";
import type { UpdateCodSettlementInput } from "@/modules/payments/payments.schemas";
import type { CodSettlementDto } from "@/modules/payments/payments.types";
import {
  deriveCodSettlementStatus,
  pendingCodAmount,
  type CodSettlementStatusValue,
} from "@/modules/payments/payments.rules";

// ───────────── Status filter ─────────────

export const COD_FILTERS = ["UNSETTLED", "PENDING", "PARTIALLY_SETTLED", "SETTLED", "ALL"] as const;
export type CodFilter = (typeof COD_FILTERS)[number];
export const DEFAULT_COD_FILTER: CodFilter = "UNSETTLED";

/** Same words as the settlement status badges. */
export const COD_FILTER_LABELS: Record<CodFilter, string> = {
  UNSETTLED: "Unsettled",
  PENDING: "Pending",
  PARTIALLY_SETTLED: "Partially settled",
  SETTLED: "Settled",
  ALL: "All",
};

/** URL value → filter (missing or unknown values fall back to "Unsettled"). */
export function codFilterFromParam(value: string | null | undefined): CodFilter {
  return (COD_FILTERS as readonly string[]).includes(value ?? "") ? (value as CodFilter) : DEFAULT_COD_FILTER;
}

/** API `status` for a filter (undefined = every settlement). */
export function codStatusQuery(filter: CodFilter): string | undefined {
  return filter === "ALL" ? undefined : filter;
}

/**
 * Heading of the totals cards. The API adds up only the parcels of the current view, so the cards must
 * say so: right after a remittance settles a parcel, "Unsettled" shows less paid, not lost money.
 */
export function codTotalsHeading(filter: CodFilter, count: number | undefined): string {
  const counted = count === undefined ? "" : ` (${count})`;
  if (filter === "ALL") return `Totals for all COD parcels${counted}`;
  return `Totals for the ${COD_FILTER_LABELS[filter].toLowerCase()} parcels listed below${counted}`;
}

/** What the totals leave out in the current view (null when every parcel is counted). */
export function codTotalsNote(filter: CodFilter): string | null {
  if (filter === "ALL") return null;
  if (filter === "UNSETTLED") return "Parcels the couriers have fully paid for are not counted here.";
  return "Parcels in the other views are not counted here.";
}

// ───────────── Remittance form ─────────────

const REFERENCE_MAX = 120;
const NOTES_MAX = 500;
const FUTURE_TOLERANCE_MS = 5 * 60_000;

/** Validation for recording a courier remittance against `collected` (paise collected by the courier). */
export function remittanceSchema(collected: number) {
  return z
    .object({
      settledAmount: paiseSchema({ min: 0, max: MONEY_LIMITS.maxOrderTotal, label: "Amount received" }),
      deductionAmount: paiseSchema({ min: 0, max: MONEY_LIMITS.maxOrderTotal, label: "Deductions" }),
      settlementReference: z
        .string()
        .max(REFERENCE_MAX, { error: `The reference can be at most ${REFERENCE_MAX} characters.` }),
      settledAt: z.string().nullable().optional(),
      notes: z.string().max(NOTES_MAX, { error: `Notes can be at most ${NOTES_MAX} characters.` }),
    })
    .superRefine(
      (values, ctx) => {
        const { settledAmount, deductionAmount } = values;
        if (
          Number.isSafeInteger(settledAmount) &&
          Number.isSafeInteger(deductionAmount) &&
          settledAmount + deductionAmount > collected
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["settledAmount"],
            message: `The amount received plus deductions cannot be more than the ${formatINR(collected)} the courier collected.`,
          });
        }
        if (values.settledAt) {
          const time = Date.parse(values.settledAt);
          if (!Number.isFinite(time)) {
            ctx.addIssue({ code: "custom", path: ["settledAt"], message: "Enter a valid date and time." });
          } else if (time > Date.now() + FUTURE_TOLERANCE_MS) {
            ctx.addIssue({ code: "custom", path: ["settledAt"], message: "The date cannot be in the future." });
          }
        }
        // Also run while an amount is still empty, so every problem shows after one submit.
      },
      { when: () => true },
    );
}

export type RemittanceFormInput = z.input<ReturnType<typeof remittanceSchema>>;
export type RemittanceFormOutput = z.output<ReturnType<typeof remittanceSchema>>;

/**
 * The form starts from what is recorded so far (amounts are cumulative). The date starts empty: the
 * server then dates a changed amount "now" and keeps the recorded date when the amounts are unchanged.
 * Pre-filling the last remittance date would back-date every later remittance to it.
 */
export function remittanceDefaults(settlement: CodSettlementDto): RemittanceFormInput {
  return {
    settledAmount: settlement.settledAmount,
    deductionAmount: settlement.deductionAmount,
    settlementReference: settlement.settlementReference ?? "",
    settledAt: undefined,
    notes: settlement.notes ?? "",
  };
}

/** PATCH body: cumulative amounts; empty text clears the reference/notes; no date = server time. */
export function toRemittancePayload(values: RemittanceFormOutput): UpdateCodSettlementInput {
  const reference = values.settlementReference.trim();
  const notes = values.notes.trim();
  return {
    settledAmount: values.settledAmount,
    deductionAmount: values.deductionAmount,
    settlementReference: reference || null,
    notes: notes || null,
    ...(values.settledAt ? { settledAt: values.settledAt } : {}),
  };
}

/** What the settlement will look like after saving (preview only; the server derives the status). */
export function remittancePreview(
  collected: number,
  settled: unknown,
  deductions: unknown,
): { pending: number; status: CodSettlementStatusValue } | null {
  if (typeof settled !== "number" || typeof deductions !== "number") return null;
  if (!Number.isSafeInteger(settled) || !Number.isSafeInteger(deductions) || settled < 0 || deductions < 0) return null;
  if (settled + deductions > collected) return null;
  return {
    pending: pendingCodAmount(collected, settled, deductions),
    status: deriveCodSettlementStatus(collected, settled, deductions),
  };
}

/** Amount that marks the parcel fully paid given the deductions entered (never negative). */
export function remainingToSettle(collected: number, deductions: unknown): number {
  const kept = typeof deductions === "number" && Number.isSafeInteger(deductions) && deductions > 0 ? deductions : 0;
  return Math.max(0, collected - kept);
}
