import { Check, Minus, Plus } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { isLightSwatch, swatchColor } from "@/lib/store/colors";
import {
  hasValue,
  type ListFilter,
  listingHref,
  type ListingState,
  priceBandsFor,
  toggleValue,
} from "@/lib/store/listing";
import { cn } from "@/lib/utils";
import type { PublicFiltersDto, PublicFilterValueDto } from "@/modules/catalog/catalog.types";

/** Values shown before "Show more". */
const VISIBLE_VALUES = 8;

/** A filter section that opens and closes in place (a native disclosure: keyboard and no-script friendly). */
function FilterGroup({
  title,
  open,
  chosen = 0,
  children,
}: {
  title: string;
  open: boolean;
  chosen?: number;
  children: ReactNode;
}) {
  return (
    <details open={open} className="group border-b border-store-hairline">
      <summary className="flex cursor-pointer list-none items-center justify-between py-5 [&::-webkit-details-marker]:hidden">
        <span className="flex items-baseline gap-2">
          <span className="font-heading text-xl text-store-ink">{title}</span>
          {chosen > 0 ? <span className="text-xs text-store-maroon tabular-nums">{chosen} chosen</span> : null}
        </span>
        <Plus className="size-4 text-store-ink group-open:hidden" aria-hidden="true" />
        <Minus className="hidden size-4 text-store-ink group-open:block" aria-hidden="true" />
      </summary>
      <div className="pb-6">{children}</div>
    </details>
  );
}

/** The first values, then the rest behind "Show more". */
function ShowMore({ items, className }: { items: ReactNode[]; className?: string }) {
  if (items.length <= VISIBLE_VALUES) return <ul className={className}>{items}</ul>;
  return (
    <div className="flex flex-col gap-3">
      <ul className={className}>{items.slice(0, VISIBLE_VALUES)}</ul>
      <details className="group/more">
        <summary className="flex min-h-8 w-fit cursor-pointer list-none items-center text-xs font-medium text-store-ink underline underline-offset-4 [&::-webkit-details-marker]:hidden">
          <span className="group-open/more:hidden">Show {items.length - VISIBLE_VALUES} more</span>
          <span className="hidden group-open/more:inline">Show fewer</span>
        </summary>
        <ul className={cn(className, "mt-3")}>{items.slice(VISIBLE_VALUES)}</ul>
      </details>
    </div>
  );
}

function ValueLink({
  href,
  selected,
  label,
  count,
  round = false,
}: {
  href: string;
  selected: boolean;
  label: string;
  count?: number;
  /** One choice of several (price): a round mark. */
  round?: boolean;
}) {
  return (
    <li>
      <Link
        href={href}
        scroll={false}
        aria-current={selected ? "true" : undefined}
        className={cn(
          "flex items-center gap-3 py-1.5 text-[0.9rem] transition-colors",
          selected ? "text-store-ink" : "text-store-ink-soft hover:text-store-ink",
        )}
      >
        <span
          className={cn(
            "flex size-4 shrink-0 items-center justify-center border transition-colors",
            round ? "rounded-full" : "",
            selected ? "border-store-maroon bg-store-maroon text-store-paper" : "border-input bg-store-surface",
          )}
          aria-hidden="true"
        >
          {selected && round ? <span className="size-1.5 rounded-full bg-store-paper" /> : null}
          {selected && !round ? <Check className="size-3" strokeWidth={2.5} /> : null}
        </span>
        <span className="min-w-0 flex-1">{label}</span>
        {count !== undefined ? <span className="text-xs text-muted-foreground tabular-nums">{count}</span> : null}
      </Link>
    </li>
  );
}

function ValueGroup({
  title,
  filter,
  values,
  basePath,
  state,
}: {
  title: string;
  filter: ListFilter;
  values: PublicFilterValueDto[];
  basePath: string;
  state: ListingState;
}) {
  if (values.length === 0) return null;
  const selected = state[filter];
  // Chosen values first, so they are never hidden behind "Show more".
  const ordered = [...values].sort((a, b) => Number(hasValue(selected, b.value)) - Number(hasValue(selected, a.value)));
  return (
    <FilterGroup title={title} open={(selected?.length ?? 0) > 0} chosen={selected?.length ?? 0}>
      <ShowMore
        className="flex flex-col"
        items={ordered.map((entry) => (
          <ValueLink
            key={entry.value}
            href={listingHref(basePath, state, { [filter]: toggleValue(selected, entry.value) })}
            selected={hasValue(selected, entry.value)}
            label={entry.value}
            count={entry.count}
          />
        ))}
      />
    </FilterGroup>
  );
}

function ColourGroup({
  values,
  basePath,
  state,
}: {
  values: PublicFilterValueDto[];
  basePath: string;
  state: ListingState;
}) {
  if (values.length === 0) return null;
  const selected = state.color;
  return (
    <FilterGroup title="Colour" open chosen={selected?.length ?? 0}>
      <ul className="grid grid-cols-4 gap-x-2 gap-y-4">
        {values.map((entry) => {
          const hex = swatchColor(entry.value);
          const isSelected = hasValue(selected, entry.value);
          return (
            <li key={entry.value}>
              <Link
                href={listingHref(basePath, state, { color: toggleValue(selected, entry.value) })}
                scroll={false}
                aria-current={isSelected ? "true" : undefined}
                className="group/swatch flex flex-col items-center gap-2 text-center"
              >
                <span
                  className={cn(
                    "relative flex size-9 items-center justify-center rounded-full ring-offset-2 ring-offset-store-surface transition-shadow",
                    isSelected
                      ? "ring-2 ring-store-maroon"
                      : "ring-1 ring-store-ink/15 group-hover/swatch:ring-store-ink/50",
                    !hex && "bg-[repeating-linear-gradient(45deg,#cbbfae_0_3px,#f4efe6_3px_6px)]",
                  )}
                  style={hex ? { backgroundColor: hex } : undefined}
                  aria-hidden="true"
                >
                  {isSelected ? (
                    <Check
                      className={cn("size-4", hex && !isLightSwatch(hex) ? "text-white" : "text-store-ink")}
                      strokeWidth={2.5}
                    />
                  ) : null}
                </span>
                <span
                  className={cn("text-[0.72rem] leading-tight", isSelected ? "text-store-ink" : "text-store-ink-soft")}
                >
                  {entry.value}
                  <span className="sr-only"> ({entry.count})</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </FilterGroup>
  );
}

/**
 * The list's filters as links (each opens the list with that value added or taken away), so they work
 * without JavaScript and search engines can follow them. A saree shows when it matches any chosen value
 * of a filter, and every filter in use.
 */
export function FilterPanel({
  basePath,
  state,
  filters,
}: {
  basePath: string;
  state: ListingState;
  filters: PublicFiltersDto;
}) {
  const bands = priceBandsFor(filters.price);
  const priceChosen = state.min !== undefined || state.max !== undefined;
  return (
    <div className="flex flex-col border-t border-store-hairline">
      <ColourGroup values={filters.colors} basePath={basePath} state={state} />
      {bands.length > 1 ? (
        <FilterGroup title="Price" open={priceChosen} chosen={priceChosen ? 1 : 0}>
          <ul className="flex flex-col">
            {bands.map((band) => {
              const selected = state.min === band.min && state.max === band.max;
              return (
                <ValueLink
                  key={band.label}
                  href={listingHref(
                    basePath,
                    state,
                    selected ? { min: undefined, max: undefined } : { min: band.min, max: band.max },
                  )}
                  selected={selected}
                  label={band.label}
                  round
                />
              );
            })}
          </ul>
        </FilterGroup>
      ) : null}
      <ValueGroup title="Style" filter="type" values={filters.sareeTypes} basePath={basePath} state={state} />
      <ValueGroup title="Fabric" filter="fabric" values={filters.fabrics} basePath={basePath} state={state} />
      <ValueGroup title="Occasion" filter="occasion" values={filters.occasions} basePath={basePath} state={state} />
      <FilterGroup title="Availability" open={Boolean(state.instock)} chosen={state.instock ? 1 : 0}>
        <ul className="flex flex-col">
          <ValueLink
            href={listingHref(basePath, state, { instock: !state.instock })}
            selected={Boolean(state.instock)}
            label="In stock only"
          />
        </ul>
      </FilterGroup>
    </div>
  );
}
