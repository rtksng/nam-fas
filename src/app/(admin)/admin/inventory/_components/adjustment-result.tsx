"use client";

import { CircleCheck } from "lucide-react";

import { DateTimeText } from "@/components/shared/date-time-text";
import { KeyValueList } from "@/components/shared/key-value-list";
import { cn } from "@/lib/utils";
import type { StockAdjustmentResultDto } from "@/modules/inventory/inventory.types";

import { BucketChangeText } from "./bucket-change";
import { formatUnits } from "./inventory-format";
import { MovementTypeBadge } from "./movement-type-badge";

/** Confirmation of a saved adjustment: the movement that was recorded (or the matching-count note). */
export function AdjustmentResult({ result, className }: { result: StockAdjustmentResultDto; className?: string }) {
  const movement = result.movement;
  return (
    <section
      aria-labelledby="adjustment-result-title"
      role="status"
      className={cn("flex flex-col gap-4 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4", className)}
    >
      <div className="flex items-start gap-2.5">
        <CircleCheck className="mt-0.5 size-5 shrink-0 text-emerald-700" aria-hidden="true" />
        <div className="flex flex-col gap-0.5">
          <h2 id="adjustment-result-title" className="text-base font-semibold text-foreground">
            {movement ? "Change saved" : "Count saved — no change needed"}
          </h2>
          <p className="text-sm text-muted-foreground">
            {movement
              ? "This entry was added to the movement history."
              : (result.note ?? "The counted quantity matches the records.")}
          </p>
        </div>
      </div>
      {movement ? (
        <KeyValueList
          columns={3}
          items={[
            { key: "type", label: "Type", value: <MovementTypeBadge type={movement.type} /> },
            { key: "units", label: "Units", value: formatUnits(movement.quantity) },
            { key: "when", label: "Recorded", value: <DateTimeText value={movement.createdAt} /> },
            {
              key: "stock",
              label: "On hand",
              value: <BucketChangeText label="On hand" before={movement.stockBefore} after={movement.stockAfter} />,
            },
            {
              key: "available",
              label: "Available",
              value: (
                <BucketChangeText label="Available" before={movement.availableBefore} after={movement.availableAfter} />
              ),
            },
            {
              key: "damaged",
              label: "Damaged",
              value: <BucketChangeText label="Damaged" before={movement.damagedBefore} after={movement.damagedAfter} />,
            },
            { key: "reason", label: "Reason", value: movement.reason, fullWidth: true },
          ]}
        />
      ) : null}
    </section>
  );
}
