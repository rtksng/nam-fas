import { cn } from "@/lib/utils";

import { bucketChange, formatSignedUnits, formatUnits } from "./inventory-format";

export interface BucketChangeTextProps {
  before: number;
  after: number;
  /** Screen-reader name of the bucket, e.g. "On hand". */
  label: string;
  className?: string;
}

/** "10 → 15 (+5)" for a changed stock bucket, or the unchanged value in muted text. */
export function BucketChangeText({ before, after, label, className }: BucketChangeTextProps) {
  const change = bucketChange(before, after);
  if (!change.changed) {
    return (
      <span className={cn("text-muted-foreground tabular-nums", className)}>
        <span className="sr-only">{label} unchanged: </span>
        {formatUnits(after)}
      </span>
    );
  }
  return (
    <span className={cn("inline-flex items-center justify-end gap-1.5 whitespace-nowrap tabular-nums", className)}>
      <span className="sr-only">
        {label} changed from {formatUnits(before)} to {formatUnits(after)}
      </span>
      <span aria-hidden="true" className="text-muted-foreground">
        {formatUnits(before)} →
      </span>
      <span aria-hidden="true" className="font-medium text-foreground">
        {formatUnits(after)}
      </span>
      <DeltaChip delta={change.delta} />
    </span>
  );
}

/** "+5" in green / "−3" in red. */
export function DeltaChip({ delta, className }: { delta: number; className?: string }) {
  if (delta === 0) return null;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "rounded-md px-1.5 py-0.5 text-xs font-medium tabular-nums",
        delta > 0 ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700",
        className,
      )}
    >
      {formatSignedUnits(delta)}
    </span>
  );
}
