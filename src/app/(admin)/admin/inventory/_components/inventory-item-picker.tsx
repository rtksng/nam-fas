"use client";

import { AsyncCombobox } from "@/components/shared/async-combobox";
import { ImageThumb } from "@/components/shared/image-thumb";
import type { InventoryRowDto } from "@/modules/inventory/inventory.types";

import { inventoryPickerKey, searchInventoryItems } from "./inventory-api";
import { formatUnits, inventoryItemName } from "./inventory-format";

export interface InventoryItemPickerProps {
  id?: string;
  value: InventoryRowDto | null;
  onChange: (item: InventoryRowDto | null) => void;
  placeholder?: string;
  clearable?: boolean;
  invalid?: boolean;
  "aria-label"?: string;
  "aria-describedby"?: string;
  className?: string;
}

/** Searchable item (product variant) picker backed by GET /inventory. */
export function InventoryItemPicker({
  id,
  value,
  onChange,
  placeholder = "Search by product name or SKU",
  clearable = false,
  invalid,
  className,
  ...aria
}: InventoryItemPickerProps) {
  return (
    <AsyncCombobox<InventoryRowDto>
      id={id}
      value={value}
      onChange={onChange}
      queryKey={inventoryPickerKey}
      fetchOptions={searchInventoryItems}
      getOptionKey={(item) => item.variantId}
      renderOption={(item) => <PickerOption item={item} />}
      renderValue={(item) => (
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 break-words">{inventoryItemName(item)}</span>
          <span className="shrink-0 font-mono text-xs text-muted-foreground">{item.sku}</span>
        </span>
      )}
      placeholder={placeholder}
      searchPlaceholder="Type a product name or SKU…"
      emptyMessage="No items match this search."
      clearable={clearable}
      invalid={invalid}
      aria-label={aria["aria-label"]}
      aria-describedby={aria["aria-describedby"]}
      // Only the outer width is set here (callers pass e.g. `w-full sm:w-80`); the shared trigger shrinks
      // inside it, so the clear button stays in the row.
      className={className}
      contentClassName="sm:min-w-96"
    />
  );
}

function PickerOption({ item }: { item: InventoryRowDto }) {
  const name = inventoryItemName(item);
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <ImageThumb src={item.thumbnailUrl} alt="" size="xs" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium break-words">{name}</span>
        <span className="text-xs break-words text-muted-foreground">
          <span className="font-mono wrap-anywhere">{item.sku}</span>
          {item.isArchived ? " · Archived" : ""}
        </span>
      </span>
      <span className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
        {formatUnits(item.available)} available
      </span>
    </span>
  );
}
