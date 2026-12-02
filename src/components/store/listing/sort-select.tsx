"use client";

import { ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";

import { listingHref, type ListingState } from "@/lib/store/listing";

export const SORT_LABELS = {
  newest: "Newest",
  price_asc: "Price, low to high",
  price_desc: "Price, high to low",
} as const;

/** Sorting the list (opens the same list, sorted, from page 1). */
export function SortSelect({ basePath, state }: { basePath: string; state: ListingState }) {
  const router = useRouter();
  return (
    <label className="relative flex h-10 items-center gap-2 text-[0.85rem]">
      <span className="text-muted-foreground">Sort</span>
      <select
        value={state.sort ?? "newest"}
        onChange={(event) =>
          router.push(listingHref(basePath, state, { sort: event.target.value as NonNullable<ListingState["sort"]> }), {
            scroll: false,
          })
        }
        className="h-10 cursor-pointer appearance-none border-b border-input bg-transparent pr-6 font-medium text-store-ink outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-store-maroon"
      >
        {Object.entries(SORT_LABELS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-0 size-4 text-store-ink" aria-hidden="true" />
    </label>
  );
}
