"use client";

import { Plus, Trash } from "lucide-react";
import * as React from "react";
import { useFieldArray, useFormState } from "react-hook-form";

import { FormTextField } from "@/components/forms/text-field";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldError, FieldLegend, FieldSet } from "@/components/ui/field";
import { PRODUCT_LIMITS } from "@/modules/products/products.rules";

import type { ProductFormControl } from "./product-form-sections";

/** Add/remove list of extra "name: details" specifications (stored as `additionalSpecs`). */
export function SpecsField({ control, disabled }: { control: ProductFormControl; disabled?: boolean }) {
  const { fields, append, remove } = useFieldArray({ control, name: "additionalSpecs" });
  const { errors } = useFormState({ control, name: "additionalSpecs" });
  const addButtonRef = React.useRef<HTMLButtonElement>(null);
  const max = PRODUCT_LIMITS.maxAdditionalSpecs;
  const listError = errors.additionalSpecs?.root?.message ?? errors.additionalSpecs?.message;

  return (
    <FieldSet className="gap-3">
      <div className="flex flex-col gap-1">
        <FieldLegend variant="label" className="mb-0">
          Additional specifications
        </FieldLegend>
        <FieldDescription>
          Anything else worth mentioning, such as &ldquo;Zari: Pure silver&rdquo; or &ldquo;Blouse fabric: Raw
          silk&rdquo;.
        </FieldDescription>
      </div>
      {fields.length > 0 ? (
        <>
          <div aria-hidden="true" className="hidden grid-cols-[minmax(0,2fr)_minmax(0,3fr)_2.25rem] gap-3 sm:grid">
            <span className="text-xs font-medium text-muted-foreground">Name</span>
            <span className="text-xs font-medium text-muted-foreground">Details</span>
          </div>
          <ol className="flex flex-col gap-3">
            {fields.map((field, index) => (
              <li
                key={field.id}
                className="grid grid-cols-[minmax(0,1fr)_2.25rem] items-start gap-x-3 gap-y-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_2.25rem]"
              >
                <FormTextField
                  control={control}
                  name={`additionalSpecs.${index}.label`}
                  label={`Specification ${index + 1} name`}
                  hideLabel
                  placeholder="e.g. Zari"
                  maxLength={PRODUCT_LIMITS.maxSpecLabelLength}
                  disabled={disabled}
                  className="col-start-1"
                />
                <FormTextField
                  control={control}
                  name={`additionalSpecs.${index}.value`}
                  label={`Specification ${index + 1} details`}
                  hideLabel
                  placeholder="e.g. Pure silver zari"
                  maxLength={PRODUCT_LIMITS.maxSpecValueLength}
                  disabled={disabled}
                  className="col-start-1 sm:col-start-2 sm:row-start-1"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="col-start-2 row-start-1 text-muted-foreground hover:text-destructive sm:col-start-3"
                  onClick={() => {
                    remove(index);
                    addButtonRef.current?.focus();
                  }}
                  disabled={disabled}
                >
                  <Trash aria-hidden="true" />
                  <span className="sr-only">Remove specification {index + 1}</span>
                </Button>
              </li>
            ))}
          </ol>
        </>
      ) : null}
      {listError ? <FieldError>{listError}</FieldError> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          ref={addButtonRef}
          type="button"
          variant="outline"
          size="sm"
          onClick={() => append({ label: "", value: "" })}
          disabled={disabled || fields.length >= max}
        >
          <Plus aria-hidden="true" />
          Add specification
        </Button>
        {fields.length >= max ? (
          <span className="text-sm text-muted-foreground">You can add up to {max} specifications.</span>
        ) : null}
      </div>
    </FieldSet>
  );
}
