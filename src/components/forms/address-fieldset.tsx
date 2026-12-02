"use client";

import type * as React from "react";
import { useWatch, type Control, type FieldPath, type FieldValues } from "react-hook-form";

import { FieldDescription, FieldLegend, FieldSet } from "@/components/ui/field";
import { INDIAN_STATES } from "@/lib/validation/indian-states";

import { FormSelectField } from "./choice-fields";
import { FormTextField } from "./text-field";

/** Default values for a recipient address sub-form (shipping/billing/customer addresses). */
export function emptyRecipientAddress() {
  return {
    name: "",
    phone: "",
    line1: "",
    line2: "",
    landmark: "",
    city: "",
    state: "",
    pincode: "",
    country: "India",
  };
}

/** Default values for a postal address without recipient (business/pickup address). */
export function emptyPostalAddress() {
  return { line1: "", line2: "", landmark: "", city: "", state: "", pincode: "", country: "India" };
}

const STATE_OPTIONS = INDIAN_STATES.map((state) => ({ value: state.name, label: state.name }));

export interface AddressFieldsetProps<TFieldValues extends FieldValues, TTransformedValues = TFieldValues> {
  control: Control<TFieldValues, unknown, TTransformedValues>;
  /** Path of the address object in the form values, e.g. "shippingAddress" or "address". */
  namePrefix: string;
  legend?: React.ReactNode;
  description?: React.ReactNode;
  /** Include recipient name and phone (default true); false for business/pickup addresses. */
  withRecipient?: boolean;
  disabled?: boolean;
  className?: string;
}

/**
 * Address sub-form matching `recipientAddressSchema` / `postalAddressSchema`: name, phone, line 1,
 * line 2, landmark, city, state (Indian states list when the country is India), PIN code, country.
 * Seed the form's defaultValues with `emptyRecipientAddress()` / `emptyPostalAddress()`.
 */
export function AddressFieldset<TFieldValues extends FieldValues, TTransformedValues = TFieldValues>({
  control,
  namePrefix,
  legend,
  description,
  withRecipient = true,
  disabled,
  className,
}: AddressFieldsetProps<TFieldValues, TTransformedValues>) {
  const path = (field: string) => `${namePrefix}.${field}` as FieldPath<TFieldValues>;
  const country = useWatch({ control, name: path("country") }) as unknown;
  const isIndia = typeof country !== "string" || country.trim() === "" || country.trim().toLowerCase() === "india";

  return (
    <FieldSet className={className} disabled={disabled}>
      {legend ? <FieldLegend>{legend}</FieldLegend> : null}
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
        {withRecipient ? (
          <>
            <FormTextField
              control={control}
              name={path("name")}
              label="Recipient name"
              required
              autoComplete="off"
              maxLength={120}
            />
            <FormTextField
              control={control}
              name={path("phone")}
              label="Phone"
              required
              type="tel"
              inputMode="tel"
              autoComplete="off"
              placeholder="10-digit mobile number"
              maxLength={20}
            />
          </>
        ) : null}
        <FormTextField
          control={control}
          name={path("line1")}
          label="Address line 1"
          description="House or flat number, building, street"
          required
          autoComplete="off"
          maxLength={200}
          className="sm:col-span-2"
        />
        <FormTextField
          control={control}
          name={path("line2")}
          label="Address line 2"
          description="Area, locality"
          optional
          autoComplete="off"
          maxLength={200}
          className="sm:col-span-2"
        />
        <FormTextField
          control={control}
          name={path("landmark")}
          label="Landmark"
          optional
          autoComplete="off"
          maxLength={120}
        />
        <FormTextField control={control} name={path("city")} label="City" required autoComplete="off" maxLength={80} />
        {isIndia ? (
          <FormSelectField
            control={control}
            name={path("state")}
            label="State"
            required
            options={STATE_OPTIONS}
            placeholder="Select state"
          />
        ) : (
          <FormTextField
            control={control}
            name={path("state")}
            label="State / region"
            required
            autoComplete="off"
            maxLength={80}
          />
        )}
        <FormTextField
          control={control}
          name={path("pincode")}
          label={isIndia ? "PIN code" : "Postal code"}
          required
          inputMode={isIndia ? "numeric" : "text"}
          autoComplete="off"
          placeholder={isIndia ? "6 digits" : undefined}
          maxLength={isIndia ? 6 : 10}
        />
        <FormTextField
          control={control}
          name={path("country")}
          label="Country"
          required
          autoComplete="off"
          maxLength={60}
        />
      </div>
    </FieldSet>
  );
}
