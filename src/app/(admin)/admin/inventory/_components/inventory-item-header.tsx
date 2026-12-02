"use client";

import { ImageThumb } from "@/components/shared/image-thumb";
import { StatusBadge } from "@/components/shared/status-badge";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { InventoryRowDto } from "@/modules/inventory/inventory.types";

import { inventoryItemName, rowStockLevel } from "./inventory-format";

/** Thumbnail, product/variant name, SKU, category and stock badge of one inventory item. */
export function InventoryItemHeader({
  item,
  size = "md",
  className,
}: {
  item: InventoryRowDto;
  size?: "sm" | "md";
  className?: string;
}) {
  const name = inventoryItemName(item);
  return (
    <div className={cn("flex min-w-0 items-center gap-3", className)}>
      {/* Decorative: the name is right next to it. */}
      <ImageThumb src={item.thumbnailUrl} alt="" size={size} />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="truncate font-medium text-foreground" title={name}>
          {name}
        </p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span className="font-mono">{item.sku}</span>
          <span aria-hidden="true">·</span>
          <span>{item.categoryName}</span>
          <StatusBadge kind="stock" status={rowStockLevel(item)} />
          {item.isArchived ? (
            <Badge variant="outline" className="text-muted-foreground">
              Archived
            </Badge>
          ) : null}
        </div>
      </div>
    </div>
  );
}
