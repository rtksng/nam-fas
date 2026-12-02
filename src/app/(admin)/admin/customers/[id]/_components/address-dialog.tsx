"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { AddressFieldset } from "@/components/forms/address-fieldset";
import { FormSwitchField } from "@/components/forms/choice-fields";
import { FormActions } from "@/components/forms/form-actions";
import { FormErrorSummary } from "@/components/forms/form-error-summary";
import { FormTextField } from "@/components/forms/text-field";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiSend, applyApiFieldErrors, getErrorMessage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import {
  CUSTOMER_LIMITS,
  createCustomerAddressSchema,
  type CreateCustomerAddress,
} from "@/modules/customers/customers.schemas";
import type { CustomerAddressDto, CustomerDetailDto } from "@/modules/customers/customers.types";

import {
  addressFormValues,
  mapAddressIssuePath,
  toCreateAddressBody,
  toUpdateAddressBody,
} from "../../_components/customer-model";
import { Notice } from "../../_components/notice";

const addressDialogSchema = z.object({ address: createCustomerAddressSchema });

const FIELD_LABELS = { "address.phone": "Phone number", "address.label": "Address label" };

export interface AddressDialogProps {
  customer: CustomerDetailDto;
  /** The address to edit, or null to add a new one. */
  address: CustomerAddressDto | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Adds or edits one address of the customer's address book. */
export function AddressDialog({ customer, address, open, onOpenChange }: AddressDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{address ? "Edit address" : "Add address"}</DialogTitle>
          <DialogDescription>
            {address
              ? "Changes apply to new orders. Orders already placed keep the address they were placed with."
              : `Save a delivery address for ${customer.name}.`}
          </DialogDescription>
        </DialogHeader>
        <AddressForm
          key={address?.id ?? "new"}
          customer={customer}
          address={address}
          onDone={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function AddressForm({
  customer,
  address,
  onDone,
}: {
  customer: CustomerDetailDto;
  address: CustomerAddressDto | null;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const isFirst = customer.addresses.length === 0;
  const form = useForm({
    resolver: zodResolver(addressDialogSchema),
    defaultValues: addressFormValues(address, customer, { makeDefault: isFirst }),
    mode: "onTouched",
  });
  const basePath = `/customers/${encodeURIComponent(customer.id)}/addresses`;
  const mutation = useMutation({
    mutationFn: (values: CreateCustomerAddress) =>
      address
        ? apiSend<CustomerAddressDto>(
            "PATCH",
            `${basePath}/${encodeURIComponent(address.id)}`,
            toUpdateAddressBody(values, address.isDefault),
          )
        : apiSend<CustomerAddressDto>("POST", basePath, toCreateAddressBody(values)),
  });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const saved = await mutation.mutateAsync(values.address);
      toast.success(address ? "Address saved" : "Address added", {
        description: saved.isDefault ? "This is the default address." : undefined,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.customers.detail(customer.id) });
      onDone();
    } catch (error) {
      if (!applyApiFieldErrors(form, error, { mapPath: mapAddressIssuePath })) {
        const message = getErrorMessage(error);
        form.setError("root.server", { type: "server", message });
        toast.error(message);
      }
    }
  });

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <FormTextField
        control={form.control}
        name="address.label"
        label="Address label"
        optional
        placeholder="For example: Home or Office"
        autoComplete="off"
        maxLength={CUSTOMER_LIMITS.addressLabelMax}
        className="sm:max-w-xs"
      />
      <AddressFieldset control={form.control} namePrefix="address" />
      {address?.isDefault ? (
        <Notice>This is the default address. To change the default, use “Set as default” on another address.</Notice>
      ) : isFirst ? (
        <Notice>The first address is the default address for new orders.</Notice>
      ) : (
        <FormSwitchField
          control={form.control}
          name="address.isDefault"
          label="Make this the default address"
          description="The default address is suggested first when you create an order for this customer."
        />
      )}
      <FormErrorSummary control={form.control} fieldLabels={FIELD_LABELS} />
      <FormActions control={form.control} submitLabel={address ? "Save address" : "Add address"} onCancel={onDone} />
    </form>
  );
}
