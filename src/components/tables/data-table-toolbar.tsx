"use client";

import { Search, X } from "lucide-react";
import * as React from "react";

import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { cn } from "@/lib/utils";

export interface DataTableToolbarProps {
  /** Committed search text (e.g. `list.params.search`). */
  searchValue?: string;
  /** Called with the trimmed text after typing pauses (or on Enter / clear). Omit to hide the search box. */
  onSearchChange?: (value: string) => void;
  searchPlaceholder?: string;
  /** Accessible name of the search box (default "Search"). */
  searchLabel?: string;
  debounceMs?: number;
  /** Filter controls, e.g. <DataTableFilterSelect … />. */
  filters?: React.ReactNode;
  /** Right-aligned actions (export, add…). */
  actions?: React.ReactNode;
  /** Shows a "Clear filters" button (pass it only when filters are active). */
  onReset?: () => void;
  resetLabel?: string;
  className?: string;
}

/** Search box (debounced), filter slot, "Clear filters" and an actions slot above a DataTable. */
export function DataTableToolbar({
  searchValue = "",
  onSearchChange,
  searchPlaceholder = "Search…",
  searchLabel = "Search",
  debounceMs = 300,
  filters,
  actions,
  onReset,
  resetLabel = "Clear filters",
  className,
}: DataTableToolbarProps) {
  return (
    <div className={cn("flex flex-col gap-3 md:flex-row md:items-center", className)}>
      <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        {onSearchChange ? (
          <DebouncedSearchInput
            value={searchValue}
            onCommit={onSearchChange}
            placeholder={searchPlaceholder}
            label={searchLabel}
            debounceMs={debounceMs}
          />
        ) : null}
        {filters}
        {onReset ? (
          <Button variant="ghost" onClick={onReset} className="text-muted-foreground hover:text-foreground">
            <X aria-hidden="true" />
            {resetLabel}
          </Button>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2 md:ml-auto">{actions}</div> : null}
    </div>
  );
}

function DebouncedSearchInput({
  value,
  onCommit,
  placeholder,
  label,
  debounceMs,
}: {
  value: string;
  onCommit: (value: string) => void;
  placeholder: string;
  label: string;
  debounceMs: number;
}) {
  const [text, setText] = React.useState(value);
  const [syncedValue, setSyncedValue] = React.useState(value);
  // The committed value changed elsewhere (Clear filters, back navigation): show it.
  if (value !== syncedValue) {
    setSyncedValue(value);
    setText(value);
  }
  const debounced = useDebouncedValue(text, debounceMs);
  const lastCommitted = React.useRef(value.trim());

  const commit = React.useCallback(
    (next: string) => {
      const trimmed = next.trim();
      if (trimmed === lastCommitted.current) return;
      lastCommitted.current = trimmed;
      onCommit(trimmed);
    },
    [onCommit],
  );

  React.useEffect(() => {
    lastCommitted.current = value.trim();
  }, [value]);

  React.useEffect(() => {
    // Only commit settled input: after an external change `debounced` may still hold the old text.
    if (debounced === text && debounced.trim() !== value.trim()) commit(debounced);
  }, [debounced, text, value, commit]);

  return (
    <InputGroup className="h-9 w-full sm:max-w-xs">
      <InputGroupInput
        type="search"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit(text);
          } else if (event.key === "Escape" && text) {
            event.preventDefault();
            setText("");
            commit("");
          }
        }}
        placeholder={placeholder}
        aria-label={label}
        autoComplete="off"
        enterKeyHint="search"
        className="[&::-webkit-search-cancel-button]:hidden"
      />
      <InputGroupAddon align="inline-start">
        <Search aria-hidden="true" />
      </InputGroupAddon>
      {text ? (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            onClick={() => {
              setText("");
              commit("");
            }}
          >
            <X aria-hidden="true" />
            <span className="sr-only">Clear search</span>
          </InputGroupButton>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  );
}

const ALL_VALUE = "__all__";

export interface DataTableFilterSelectProps<V extends string = string> {
  /** Visible prefix and accessible name of the dropdown, e.g. "Status" (shown as "Status: All statuses"). */
  label: string;
  /** Current filter value; undefined = no filter. */
  value: V | undefined;
  onChange: (value: V | undefined) => void;
  options: readonly { value: V; label: React.ReactNode }[];
  /** Label of the "no filter" option (default "All"). */
  allLabel?: string;
  className?: string;
}

/** Compact filter dropdown for toolbars; the "All" option clears the filter. */
export function DataTableFilterSelect<V extends string = string>({
  label,
  value,
  onChange,
  options,
  allLabel = "All",
  className,
}: DataTableFilterSelectProps<V>) {
  const selected = value === undefined ? undefined : options.find((option) => option.value === value);
  return (
    <Select value={value ?? ALL_VALUE} onValueChange={(next) => onChange(next === ALL_VALUE ? undefined : (next as V))}>
      {/* Comboboxes do not take their name from content: label explicitly; the content is read as the value. */}
      <SelectTrigger
        aria-label={label}
        className={cn("w-full min-w-40 sm:w-auto", value && "border-primary bg-primary/5", className)}
      >
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
          <span className="shrink-0 text-muted-foreground">{label}:</span>
          {/* Explicit text so the current choice is also in the server-rendered HTML. */}
          {/* A value without an option (still loading, or from an old link) never shows its raw id. */}
          <SelectValue className="min-w-0 break-words">
            {value === undefined ? allLabel : (selected?.label ?? "Selected")}
          </SelectValue>
        </span>
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        <SelectItem value={ALL_VALUE}>{allLabel}</SelectItem>
        <SelectSeparator />
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
