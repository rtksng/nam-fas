"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";

import { FormActions } from "@/components/forms/form-actions";
import { FormErrorSummary } from "@/components/forms/form-error-summary";
import { FormTextareaField, FormTextField } from "@/components/forms/text-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { apiSend, applyApiFieldErrors, getErrorMessage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import {
  CUSTOMER_LIMITS,
  updateCustomerSchema,
  type UpdateCustomer,
  type UpdateCustomerInput,
} from "@/modules/customers/customers.schemas";
import type { CustomerDetailDto, DuplicateCustomerMatch } from "@/modules/customers/customers.types";

import { customerEditValues, getDuplicateMatches, toUpdateCustomerBody } from "../../_components/customer-model";
import { DuplicateMatches } from "../../_components/duplicate-matches";

export interface CustomerEditDialogProps {
  customer: CustomerDetailDto;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Edits name, phone, email (may be cleared) and notes; warns when the phone/email belongs to someone else. */
export function CustomerEditDialog({ customer, open, onOpenChange }: CustomerEditDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit customer</DialogTitle>
          <DialogDescription>
            Changes apply to new orders. Orders already placed keep the details they were placed with.
          </DialogDescription>
        </DialogHeader>
        <EditCustomerForm customer={customer} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

interface DuplicateState {
  matches: DuplicateCustomerMatch[];
  /** Phone/email as typed when the warning appeared: editing them hides the warning. */
  phone: string;
  email: string;
}

function EditCustomerForm({ customer, onDone }: { customer: CustomerDetailDto; onDone: () => void }) {
  const queryClient = useQueryClient();
  const form = useForm({
    resolver: zodResolver(updateCustomerSchema),
    defaultValues: customerEditValues(customer),
    mode: "onTouched",
  });
  const [phone, email] = useWatch({ control: form.control, name: ["phone", "email"] });
  const [duplicates, setDuplicates] = React.useState<DuplicateState | null>(null);
  const mutation = useMutation({
    mutationFn: (body: UpdateCustomerInput) =>
      apiSend<CustomerDetailDto>("PATCH", `/customers/${encodeURIComponent(customer.id)}`, body),
  });
  const showDuplicates =
    duplicates !== null && duplicates.phone === (phone ?? "") && duplicates.email === (email ?? "");

  async function save(values: UpdateCustomer, allowDuplicate: boolean) {
    try {
      const updated = await mutation.mutateAsync(toUpdateCustomerBody(values, allowDuplicate));
      queryClient.setQueryData(queryKeys.customers.detail(customer.id), updated);
      // Lists, the order form's customer picker and duplicate checks all show the name/phone/email.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.customers.all(),
        predicate: (query) => query.queryKey[1] !== "detail",
      });
      toast.success("Customer details saved");
      onDone();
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

  const onSubmit = form.handleSubmit((values) => save(values, false));
  // Validates and sends the CURRENT values: other fields may have been corrected after the warning appeared.
  const onSaveAnyway = form.handleSubmit((values) => save(values, true));

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <FormTextField
        control={form.control}
        name="name"
        label="Full name"
        required
        autoComplete="off"
        maxLength={CUSTOMER_LIMITS.nameMax}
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
        description="Leave empty to remove the email."
        optional
        type="email"
        inputMode="email"
        autoComplete="off"
        maxLength={CUSTOMER_LIMITS.emailMax}
      />
      <FormTextareaField
        control={form.control}
        name="notes"
        label="Notes"
        description="Only you can see these."
        optional
        maxLength={CUSTOMER_LIMITS.notesMax}
        showCount
        rows={3}
      />
      {showDuplicates && duplicates ? (
        <DuplicateMatches matches={duplicates.matches} mode="update">
          <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => void onSaveAnyway()}>
            {mutation.isPending ? <Spinner aria-hidden="true" /> : null}
            Save anyway
          </Button>
        </DuplicateMatches>
      ) : null}
      <FormErrorSummary control={form.control} />
      <FormActions control={form.control} isPending={mutation.isPending} submitLabel="Save changes" onCancel={onDone} />
    </form>
  );
}
