"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import * as React from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";

import { AddressFieldset } from "@/components/forms/address-fieldset";
import { FormActions } from "@/components/forms/form-actions";
import { FormErrorSummary } from "@/components/forms/form-error-summary";
import { FormTextareaField, FormTextField } from "@/components/forms/text-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ROUTES } from "@/config/constants";
import { apiSend, applyApiFieldErrors, getErrorMessage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import {
  CUSTOMER_LIMITS,
  createCustomerSchema,
  type CreateCustomer,
  type CreateCustomerInput,
} from "@/modules/customers/customers.schemas";
import type { CustomerDetailDto, DuplicateCustomerMatch } from "@/modules/customers/customers.types";

import { emptyCustomerValues, getDuplicateMatches, newCustomerAddress, toCreateCustomerBody } from "./customer-model";
import { DuplicateMatches } from "./duplicate-matches";

export interface CustomerCreateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** "Add customer": contact details and an optional first address; warns about possible duplicates. */
export function CustomerCreateDialog({ open, onOpenChange }: CustomerCreateDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Add customer</DialogTitle>
          <DialogDescription>
            Save the customer&apos;s contact details. You can add a delivery address now or later.
          </DialogDescription>
        </DialogHeader>
        <CreateCustomerForm onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

const FIELD_LABELS = { "address.name": "Recipient name", "address.phone": "Address phone number" };

interface DuplicateState {
  matches: DuplicateCustomerMatch[];
  /** Phone/email as typed when the warning appeared: editing them hides the warning. */
  phone: string;
  email: string;
}

function CreateCustomerForm({ onDone }: { onDone: () => void }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const form = useForm({
    resolver: zodResolver(createCustomerSchema),
    defaultValues: emptyCustomerValues(),
    mode: "onTouched",
  });
  const [address, phone, email] = useWatch({ control: form.control, name: ["address", "phone", "email"] });
  const [duplicates, setDuplicates] = React.useState<DuplicateState | null>(null);
  const mutation = useMutation({
    mutationFn: (body: CreateCustomerInput) => apiSend<CustomerDetailDto>("POST", "/customers", body),
  });
  const showDuplicates =
    duplicates !== null && duplicates.phone === (phone ?? "") && duplicates.email === (email ?? "");

  async function create(values: CreateCustomer, allowDuplicate: boolean) {
    try {
      const created = await mutation.mutateAsync(toCreateCustomerBody(values, allowDuplicate));
      queryClient.setQueryData(queryKeys.customers.detail(created.id), created);
      void queryClient.invalidateQueries({ queryKey: queryKeys.customers.all(), exact: false });
      toast.success("Customer added", { description: created.name });
      onDone();
      router.push(`${ROUTES.customers}/${created.id}`);
    } catch (error) {
      const matches = getDuplicateMatches(error);
      if (matches) {
        setDuplicates({ matches, phone: form.getValues("phone") ?? "", email: form.getValues("email") ?? "" });
        return;
      }
      if (!applyApiFieldErrors(form, error)) {
        const message = getErrorMessage(error);
        form.setError("root.server", { type: "server", message });
        toast.error(message);
      }
    }
  }

  const onSubmit = form.handleSubmit((values) => create(values, false));
  // Validates and sends the CURRENT values: other fields may have been corrected after the warning appeared.
  const onCreateAnyway = form.handleSubmit((values) => create(values, true));

  function toggleAddress(checked: boolean) {
    if (checked) {
      form.setValue("address", newCustomerAddress(form.getValues("name") ?? "", form.getValues("phone") ?? ""));
    } else {
      form.setValue("address", null);
      form.clearErrors("address");
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
        <FormTextField
          control={form.control}
          name="name"
          label="Full name"
          required
          autoComplete="off"
          maxLength={CUSTOMER_LIMITS.nameMax}
          autoFocus
        />
        <FormTextField
          control={form.control}
          name="phone"
          label="Phone number"
          description="10-digit mobile number, or + and the country code."
          required
          type="tel"
          inputMode="tel"
          autoComplete="off"
          maxLength={20}
        />
        <FormTextField
          control={form.control}
          name="email"
          label="Email"
          optional
          type="email"
          inputMode="email"
          autoComplete="off"
          maxLength={CUSTOMER_LIMITS.emailMax}
          className="sm:col-span-2"
        />
        <FormTextareaField
          control={form.control}
          name="notes"
          label="Notes"
          description="Only you can see these, for example preferred colours or blouse size."
          optional
          maxLength={CUSTOMER_LIMITS.notesMax}
          showCount
          rows={2}
          className="sm:col-span-2"
        />
      </div>

      <div className="flex items-start justify-between gap-4 rounded-lg border bg-muted/30 p-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor="customer-create-with-address">Add a delivery address now</Label>
          <p id="customer-create-with-address-hint" className="text-sm text-muted-foreground">
            It becomes the customer&apos;s default address for orders.
          </p>
        </div>
        <Switch
          id="customer-create-with-address"
          checked={address !== null && address !== undefined}
          onCheckedChange={toggleAddress}
          aria-describedby="customer-create-with-address-hint"
        />
      </div>
      {address ? (
        <div className="flex flex-col gap-5">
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
          <AddressFieldset control={form.control} namePrefix="address" legend="Delivery address" />
        </div>
      ) : null}

      {showDuplicates && duplicates ? (
        <DuplicateMatches matches={duplicates.matches} mode="create">
          <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => void onCreateAnyway()}>
            {mutation.isPending ? <Spinner aria-hidden="true" /> : null}
            Create anyway
          </Button>
        </DuplicateMatches>
      ) : null}
      <FormErrorSummary control={form.control} fieldLabels={FIELD_LABELS} />
      <FormActions
        control={form.control}
        isPending={mutation.isPending}
        submitLabel="Add customer"
        pendingLabel="Adding…"
        onCancel={onDone}
      />
    </form>
  );
}
