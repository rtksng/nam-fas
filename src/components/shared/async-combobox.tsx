"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronsUpDownIcon, XIcon } from "lucide-react";
import * as React from "react";

import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { getErrorMessage } from "@/lib/http/client";
import { cn } from "@/lib/utils";

export interface AsyncComboboxProps<T> {
  /** Id of the trigger button (pair it with a `<label htmlFor>`). */
  id?: string;
  /** The selected option (keep the whole option so the trigger can show it without refetching). */
  value: T | null;
  onChange: (value: T | null) => void;
  /** TanStack Query key for one search, e.g. `(search) => queryKeys.products.variantSearch(search)`. */
  queryKey: (search: string) => readonly unknown[];
  /** Loads the options for the (debounced, trimmed) search text. */
  fetchOptions: (search: string, signal: AbortSignal) => Promise<T[]>;
  /** Unique, stable key of an option (e.g. its id). */
  getOptionKey: (option: T) => string;
  /** Row content in the dropdown. */
  renderOption: (option: T) => React.ReactNode;
  /** Trigger content for the selected option. */
  renderValue: (option: T) => React.ReactNode;
  /** Options that are shown but cannot be picked (e.g. out of stock). */
  isOptionDisabled?: (option: T) => boolean;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  /** Minimum characters before searching (0 = load suggestions as soon as the list opens). */
  minSearchLength?: number;
  /** Show a button that clears the selection. */
  clearable?: boolean;
  disabled?: boolean;
  /** Marks the trigger invalid (form validation). */
  invalid?: boolean;
  "aria-label"?: string;
  "aria-describedby"?: string;
  className?: string;
  /** Extra classes for the dropdown (it is at least as wide as the trigger). */
  contentClassName?: string;
}

/**
 * Searchable single-select backed by an API search (customers, product variants, …). The server does
 * the filtering: the text is debounced, results are cached per search text and the previous results
 * stay visible while the next ones load. Keyboard: Enter/Space opens, type to search, arrows + Enter
 * to pick, Escape closes.
 *
 * @example
 * <AsyncCombobox
 *   value={variant}
 *   onChange={setVariant}
 *   queryKey={(s) => queryKeys.products.variantSearch(s)}
 *   fetchOptions={(s, signal) => apiGet<SellableVariantDto[]>("/products/variants", { search: s, limit: 20 }, { signal })}
 *   getOptionKey={(v) => v.variantId}
 *   renderOption={(v) => <VariantRow variant={v} />}
 *   renderValue={(v) => v.productName}
 *   placeholder="Search products by name or SKU"
 * />
 */
export function AsyncCombobox<T>({
  id,
  value,
  onChange,
  queryKey,
  fetchOptions,
  getOptionKey,
  renderOption,
  renderValue,
  isOptionDisabled,
  placeholder = "Select…",
  searchPlaceholder = "Type to search…",
  emptyMessage = "No matches found.",
  minSearchLength = 0,
  clearable = false,
  disabled = false,
  invalid = false,
  className,
  contentClassName,
  ...aria
}: AsyncComboboxProps<T>) {
  const [open, setOpen] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const debounced = useDebouncedValue(search.trim(), 250);
  const ready = debounced.length >= minSearchLength;

  const query = useQuery({
    queryKey: queryKey(debounced),
    queryFn: ({ signal }) => fetchOptions(debounced, signal),
    enabled: open && ready,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });

  const options = ready ? (query.data ?? []) : [];
  const selectedKey = value === null ? null : getOptionKey(value);
  const waiting = ready && (query.isPending || (query.isFetching && query.isPlaceholderData));

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) setSearch("");
  }

  return (
    <div className={cn("flex min-w-0 items-center gap-1", className)}>
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-invalid={invalid || undefined}
            aria-label={aria["aria-label"]}
            aria-describedby={aria["aria-describedby"]}
            disabled={disabled}
            // `flex-1 min-w-0` replaces the base `shrink-0`, so the trigger shrinks and the clear
            // button stays inside narrow containers.
            className="h-auto min-h-9 w-full min-w-0 flex-1 justify-between px-3 py-1.5 font-normal whitespace-normal"
          >
            {/* Long names wrap (never cut short): the trigger grows instead. */}
            <span className={cn("min-w-0 flex-1 text-left break-words", value === null && "text-muted-foreground")}>
              {value === null ? placeholder : renderValue(value)}
            </span>
            <ChevronsUpDownIcon className="size-4 shrink-0 opacity-50" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          // The pop-up is a dialog (Radix): it needs a name of its own (WCAG 4.1.2).
          aria-label={aria["aria-label"] ?? searchPlaceholder ?? "Search"}
          className={cn("w-(--radix-popover-trigger-width) min-w-72 p-0", contentClassName)}
        >
          <Command shouldFilter={false}>
            <CommandInput value={search} onValueChange={setSearch} placeholder={searchPlaceholder} />
            <CommandList aria-busy={waiting || undefined}>
              {!ready ? (
                <p className="px-3 py-4 text-sm text-muted-foreground">
                  Type at least {minSearchLength} character{minSearchLength === 1 ? "" : "s"} to search.
                </p>
              ) : query.isError && options.length === 0 ? (
                <p role="alert" className="px-3 py-4 text-sm text-destructive">
                  {getErrorMessage(query.error, "Could not load the options. Please try again.")}
                </p>
              ) : waiting && options.length === 0 ? (
                <p className="flex items-center gap-2 px-3 py-4 text-sm text-muted-foreground">
                  <Spinner className="size-4" aria-hidden /> Searching…
                </p>
              ) : (
                <>
                  <CommandEmpty>{emptyMessage}</CommandEmpty>
                  <CommandGroup>
                    {options.map((option) => {
                      const key = getOptionKey(option);
                      return (
                        <CommandItem
                          key={key}
                          value={key}
                          disabled={isOptionDisabled?.(option)}
                          data-checked={key === selectedKey || undefined}
                          onSelect={() => {
                            onChange(option);
                            handleOpenChange(false);
                          }}
                        >
                          <div className="min-w-0 flex-1">{renderOption(option)}</div>
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                </>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {clearable && value !== null && !disabled ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Clear selection"
          onClick={() => onChange(null)}
        >
          <XIcon aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}
