import { STOCK_STATUS_LABELS, type StockStatus } from "@/modules/catalog/catalog.rules";
import { cn } from "@/lib/utils";

/** "Only a few left" or "Sold out" (nothing for plain "In stock" unless `showInStock`). */
export function StockBadge({
  status,
  showInStock = false,
  className,
}: {
  status: StockStatus;
  showInStock?: boolean;
  className?: string;
}) {
  if (status === "IN_STOCK" && !showInStock) return null;
  return (
    <span
      className={cn(
        "inline-flex w-fit items-center rounded-sm px-2 py-0.5 text-[0.7rem] font-medium tracking-wide uppercase",
        status === "SOLD_OUT" && "bg-store-ink text-white",
        status === "FEW_LEFT" && "bg-amber-100 text-amber-900",
        status === "IN_STOCK" && "bg-emerald-50 text-emerald-800",
        className,
      )}
    >
      {STOCK_STATUS_LABELS[status]}
    </span>
  );
}
