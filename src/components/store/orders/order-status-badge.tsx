import type { OrderStatus } from "@/generated/prisma/enums";
import { ORDER_STATUS_TEXT, ORDER_STATUS_TONE } from "@/lib/store/order-labels";
import { cn } from "@/lib/utils";

export function OrderStatusBadge({ status, className }: { status: OrderStatus; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex w-fit items-center px-2 py-0.5 text-xs font-medium",
        ORDER_STATUS_TONE[status],
        className,
      )}
    >
      {ORDER_STATUS_TEXT[status]}
    </span>
  );
}
