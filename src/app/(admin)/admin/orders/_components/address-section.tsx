"use client";

import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import type * as React from "react";
import { useWatch } from "react-hook-form";

import { AddressFieldset, emptyRecipientAddress } from "@/components/forms/address-fieldset";
import { FormCheckboxField } from "@/components/forms/choice-fields";
import { SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatAddressLines } from "@/lib/validation/address";
import { formatPhone } from "@/lib/validation/phone";
import type { CustomerAddressDto } from "@/modules/customers/customers.types";

import {
  addressValuesFrom,
  phoneForInput,
  sameAddressValues,
  type AddressFormValues,
  type CustomerChoice,
  type OrderFormApi,
  type OrderFormMode,
} from "./order-form-model";

const OTHER_ADDRESS = "__other__";

export interface AddressSectionProps {
  form: OrderFormApi;
  mode: OrderFormMode;
  /** Saved addresses of the order's customer (default first). */
  savedAddresses: readonly CustomerAddressDto[];
  savedAddressesLoading?: boolean;
  /** The customer's saved addresses could not be loaded (the address can still be typed). */
  savedAddressesError?: boolean;
  onRetrySavedAddresses?: () => void;
  /** Used to pre-fill the recipient when switching to a different address. */
  customer: CustomerChoice | null;
}

/** Delivery address (optionally picked from the customer's saved addresses) and billing address. */
export function AddressSection({
  form,
  mode,
  savedAddresses,
  savedAddressesLoading,
  savedAddressesError,
  onRetrySavedAddresses,
  customer,
}: AddressSectionProps) {
  const control = form.control;
  const shipping = useWatch({ control, name: "shippingAddress" });
  const billingSame = useWatch({ control, name: "billingSameAsShipping" });
  // The saved address the delivery address currently matches (editing a field "un-selects" it).
  const selectedId =
    savedAddresses.find((address) => sameAddressValues(addressValuesFrom(address), shipping))?.id ?? null;

  function applyAddress(values: AddressFormValues, saveToCustomer: boolean) {
    form.setValue("shippingAddress", values, {
      shouldDirty: true,
      shouldValidate: form.getFieldState("shippingAddress").invalid,
    });
    if (mode === "create") form.setValue("saveAddress", saveToCustomer, { shouldDirty: true });
  }

  function handleSavedAddressChange(value: string) {
    if (value === OTHER_ADDRESS) {
      if (selectedId === null) return;
      applyAddress(
        { ...emptyRecipientAddress(), name: customer?.name ?? "", phone: phoneForInput(customer?.phone) },
        true,
      );
      return;
    }
    const address = savedAddresses.find((candidate) => candidate.id === value);
    if (address) applyAddress(addressValuesFrom(address), false);
  }

  return (
    <SectionCard
      id="order-address"
      title="Delivery address"
      description={
        savedAddresses.length > 0
          ? "Pick one of the customer's saved addresses or type a new one. You can still edit it below."
          : "Where the parcel should be delivered."
      }
    >
      <div className="flex flex-col gap-6">
        {savedAddressesLoading ? (
          <div className="grid gap-2 sm:grid-cols-2" aria-hidden="true">
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
          </div>
        ) : savedAddressesError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
          >
            <span>The customer’s saved addresses could not be loaded. You can still type the address below.</span>
            {onRetrySavedAddresses ? (
              <Button type="button" variant="outline" size="sm" className="bg-card" onClick={onRetrySavedAddresses}>
                Try again
              </Button>
            ) : null}
          </div>
        ) : savedAddresses.length > 0 ? (
          <RadioGroupPrimitive.Root
            value={selectedId ?? OTHER_ADDRESS}
            onValueChange={handleSavedAddressChange}
            aria-label="Saved addresses"
            className="grid grid-cols-1 gap-2 sm:grid-cols-2"
          >
            {savedAddresses.map((address) => (
              <SavedAddressOption key={address.id} address={address} />
            ))}
            <RadioOptionCard value={OTHER_ADDRESS}>
              <span className="font-medium">
                {selectedId === null ? "Address entered below" : "A different address"}
              </span>
              <span className="text-muted-foreground">Type the address in the form below.</span>
            </RadioOptionCard>
          </RadioGroupPrimitive.Root>
        ) : null}

        <AddressFieldset control={control} namePrefix="shippingAddress" />

        {mode === "create" && selectedId === null ? (
          <FormCheckboxField
            control={control}
            name="saveAddress"
            label="Save this address to the customer"
            description="It can then be picked from the customer's saved addresses next time."
          />
        ) : null}

        <Separator />

        <FormCheckboxField
          control={control}
          name="billingSameAsShipping"
          label="Billing address is the same as the delivery address"
          description="Untick to enter a different address for the invoice."
        />
        {billingSame ? null : (
          <AddressFieldset control={control} namePrefix="billingAddress" legend="Billing address" />
        )}
      </div>
    </SectionCard>
  );
}

function SavedAddressOption({ address }: { address: CustomerAddressDto }) {
  const lines = formatAddressLines({
    ...address,
    line2: address.line2 ?? undefined,
    landmark: address.landmark ?? undefined,
  });
  return (
    <RadioOptionCard value={address.id}>
      <span className="flex flex-wrap items-center gap-2 font-medium">
        {address.label || "Saved address"}
        {address.isDefault ? (
          <Badge variant="secondary" className="font-normal">
            Default
          </Badge>
        ) : null}
      </span>
      <span>
        {address.name} · {formatPhone(address.phone)}
      </span>
      <span className="text-muted-foreground">{lines.join(", ")}</span>
    </RadioOptionCard>
  );
}

function RadioOptionCard({ value, children }: { value: string; children: React.ReactNode }) {
  return (
    <RadioGroupPrimitive.Item
      value={value}
      className={cn(
        "group flex w-full items-start gap-3 rounded-lg border bg-background p-3 text-left text-sm transition-colors outline-none hover:bg-muted/60",
        "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
        "data-[state=checked]:border-primary data-[state=checked]:bg-primary/5",
      )}
    >
      <span
        aria-hidden="true"
        className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-input group-data-[state=checked]:border-primary"
      >
        <RadioGroupPrimitive.Indicator className="size-2 rounded-full bg-primary" />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">{children}</span>
    </RadioGroupPrimitive.Item>
  );
}
