import { Badge } from "@/components/ui/badge";
import type { InventoryMovementType } from "@/generated/prisma/enums";
import { cn } from "@/lib/utils";

import { isMovementType, MOVEMENT_TYPE_INFO, movementTypeLabel, type MovementTone } from "./movement-types";

const TONE_CLASSES: Record<MovementTone, string> = {
  positive: "border-emerald-200 bg-emerald-50 text-emerald-800",
  negative: "border-violet-200 bg-violet-50 text-violet-800",
  reserve: "border-sky-200 bg-sky-50 text-sky-800",
  release: "border-teal-200 bg-teal-50 text-teal-800",
  damage: "border-red-200 bg-red-50 text-red-700",
  count: "border-indigo-200 bg-indigo-50 text-indigo-800",
  neutral: "border-stone-200 bg-stone-100 text-stone-700",
};

/** Movement type pill with a plain label; the explanation is available as a tooltip title. */
export function MovementTypeBadge({ type, className }: { type: InventoryMovementType; className?: string }) {
  const info = isMovementType(type) ? MOVEMENT_TYPE_INFO[type] : null;
  return (
    <Badge
      variant="outline"
      title={info?.description}
      className={cn("font-medium", TONE_CLASSES[info?.tone ?? "neutral"], className)}
    >
      {info?.label ?? movementTypeLabel(type)}
    </Badge>
  );
}
