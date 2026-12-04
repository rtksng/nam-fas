"use client";

import { Plus, X } from "lucide-react";
import * as React from "react";
import { useController, type FieldPath, type FieldValues } from "react-hook-form";

import { controlA11yProps, FieldFrame, getFieldIds, type FormFieldBaseProps } from "@/components/forms/field-frame";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { addChips, chipFeedback, firstErrorMessage, type ChipRules } from "./catalog-utils";

export interface FormChipsFieldProps<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
>
  extends FormFieldBaseProps<TFieldValues, TName, TTransformedValues>, ChipRules {
  placeholder?: string;
  /** Singular/plural noun for messages ("tag"/"tags"). */
  noun: { one: string; many: string };
  /** One-click additions shown under the input (e.g. common occasions). */
  suggestions?: readonly string[];
}

/**
 * Tag-style input bound to a `string[]` field: type an entry and press Enter or comma (pasting a
 * comma-separated list adds them all); entries show as removable chips. Backspace in the empty input
 * removes the last entry. Text still in the box is added when the field loses focus.
 */
export function FormChipsField<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
>({
  control,
  name,
  label,
  description,
  required,
  optional,
  disabled,
  hideLabel,
  id,
  className,
  placeholder,
  maxItems,
  maxLength,
  lowercase,
  noun,
  suggestions,
}: FormChipsFieldProps<TFieldValues, TName, TTransformedValues>) {
  const {
    field: { ref, value: fieldValue, onChange, onBlur, disabled: fieldDisabled },
    fieldState,
  } = useController({ control, name });
  const ids = getFieldIds(name, id);
  const hintId = `${ids.id}-hint`;
  const values = React.useMemo(() => (Array.isArray(fieldValue) ? (fieldValue as string[]) : []), [fieldValue]);
  const [text, setText] = React.useState("");
  const [feedback, setFeedback] = React.useState<string | null>(null);
  const error = fieldState.error?.message ?? firstErrorMessage(fieldState.error);
  const isDisabled = Boolean(disabled || fieldDisabled);
  const rules: ChipRules = { maxItems, maxLength, lowercase };
  const full = values.length >= maxItems;

  function add(raw: string): boolean {
    if (!raw.trim()) return true;
    const result = addChips(values, raw, rules);
    if (result.added.length > 0) onChange(result.values);
    setFeedback(chipFeedback(result, rules, noun));
    return result.added.length > 0 || result.duplicates.length > 0;
  }

  function remove(index: number) {
    const next = values.filter((_, position) => position !== index);
    onChange(next);
    setFeedback(null);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      if (add(text)) setText("");
    } else if (event.key === "Backspace" && text === "" && values.length > 0) {
      event.preventDefault();
      remove(values.length - 1);
    }
  }

  function handlePaste(event: React.ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData("text");
    if (!/[,\n]/.test(pasted)) return;
    event.preventDefault();
    add(`${text},${pasted}`);
    setText("");
  }

  const a11y = controlA11yProps(ids, { invalid: Boolean(error), hasDescription: Boolean(description), required });
  const describedBy = [a11y["aria-describedby"], feedback ? hintId : null].filter(Boolean).join(" ") || undefined;
  const remainingSuggestions = (suggestions ?? []).filter(
    (suggestion) => !values.some((value) => value.toLowerCase() === suggestion.toLowerCase()),
  );

  return (
    <FieldFrame
      control={control}
      name={name}
      ids={ids}
      label={label}
      description={description}
      error={error}
      required={required}
      optional={optional}
      hideLabel={hideLabel}
      className={className}
    >
      <div
        className={cn(
          "flex min-h-9 w-full flex-wrap items-center gap-1.5 rounded-lg border border-input bg-transparent px-2 py-1.5 transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
          error && "border-destructive ring-3 ring-destructive/20",
          isDisabled && "cursor-not-allowed bg-input/50 opacity-50",
        )}
      >
        {values.length > 0 ? (
          <ul className="contents" aria-label={`${typeof label === "string" ? label : noun.many} added`}>
            {values.map((value, index) => (
              <li
                key={`${value}-${index}`}
                className="inline-flex max-w-full items-center gap-1 rounded-md bg-secondary py-0.5 pr-0.5 pl-2 text-sm text-secondary-foreground"
              >
                <span className="min-w-0 break-words">{value}</span>
                <button
                  type="button"
                  onClick={() => remove(index)}
                  disabled={isDisabled}
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  <X className="size-3.5" aria-hidden="true" />
                  <span className="sr-only">Remove {value}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <input
          {...a11y}
          aria-describedby={describedBy}
          ref={ref}
          name={name}
          type="text"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            if (feedback) setFeedback(null);
          }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onBlur={() => {
            if (add(text)) setText("");
            onBlur();
          }}
          disabled={isDisabled}
          placeholder={full ? `Limit of ${maxItems} reached` : placeholder}
          maxLength={maxLength * 4}
          autoComplete="off"
          enterKeyHint="enter"
          className="h-6 min-w-32 flex-1 bg-transparent px-1 text-base outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed md:text-sm"
        />
      </div>
      {feedback ? (
        <p id={hintId} role="status" className="text-sm text-amber-700">
          {feedback}
        </p>
      ) : null}
      {remainingSuggestions.length > 0 && !full && !isDisabled ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">Quick add:</span>
          {remainingSuggestions.map((suggestion) => (
            <Button
              key={suggestion}
              type="button"
              variant="outline"
              size="xs"
              onClick={() => add(suggestion)}
              aria-label={`Add ${suggestion}`}
            >
              <Plus aria-hidden="true" />
              {suggestion}
            </Button>
          ))}
        </div>
      ) : null}
    </FieldFrame>
  );
}
