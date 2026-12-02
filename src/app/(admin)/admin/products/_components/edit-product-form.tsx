"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Undo2 } from "lucide-react";
import * as React from "react";
import { useForm, useFormState } from "react-hook-form";
import { toast } from "sonner";

import { FormActions } from "@/components/forms/form-actions";
import { FormErrorSummary } from "@/components/forms/form-error-summary";
import { Button } from "@/components/ui/button";
import { apiSend, applyApiFieldErrors, getErrorMessage } from "@/lib/http/client";
import type { ProductDetailDto } from "@/modules/products/products.types";

import { productApiPath, refreshProductData } from "./catalog-api";
import { ProductFormSections } from "./product-form-sections";
import {
  changedProductFields,
  productEditFormSchema,
  productToFormValues,
  toUpdateProductPayload,
  type ProductFormInput,
  type ProductFormValues,
} from "./product-form-values";
import { useUnsavedChangesWarning } from "./use-catalog-hooks";

/** "Details" tab: every product field except stock (managed in Inventory). Archived products are read-only. */
export function EditProductForm({ product }: { product: ProductDetailDto }) {
  const queryClient = useQueryClient();
  const archived = product.status === "ARCHIVED";
  const [initialValues] = React.useState(() => productToFormValues(product));
  // The saved values the form is compared with. A save sends only the fields the admin changed, so it
  // never puts stale values back over changes made elsewhere (status buttons, another device).
  const baseline = React.useRef(initialValues);
  const form = useForm<ProductFormInput, unknown, ProductFormValues>({
    resolver: zodResolver(productEditFormSchema),
    defaultValues: initialValues,
    mode: "onTouched",
  });
  const { isDirty } = useFormState({ control: form.control });

  // The product can change elsewhere on the page (status buttons): take over the new values but keep
  // whatever the admin has edited and not saved yet. `keepDirty`: without it React Hook Form marks the
  // form unchanged, which disables "Save changes" while the unsaved edits are still on screen.
  const syncedVersion = React.useRef(product.updatedAt);
  React.useEffect(() => {
    if (product.updatedAt === syncedVersion.current) return;
    syncedVersion.current = product.updatedAt;
    baseline.current = productToFormValues(product);
    form.reset(baseline.current, { keepDirtyValues: true, keepDirty: true });
  }, [product, form]);

  const save = useMutation({
    // Only what differs from the saved values (pricing as a partial).
    mutationFn: (values: ProductFormValues) => {
      const body = toUpdateProductPayload(values, changedProductFields(form.getValues(), baseline.current));
      return apiSend<ProductDetailDto>("PATCH", productApiPath(product.id), body);
    },
    onSuccess: async (updated) => {
      syncedVersion.current = updated.updatedAt;
      baseline.current = productToFormValues(updated);
      form.reset(baseline.current);
      await refreshProductData(queryClient, { product: updated, categories: true });
      toast.success("Changes saved");
    },
    onError: (error) => {
      if (!applyApiFieldErrors(form, error)) toast.error(getErrorMessage(error));
    },
  });

  useUnsavedChangesWarning(isDirty && !archived);

  const onSubmit = form.handleSubmit(async (values) => {
    if (archived) return;
    await save.mutateAsync(values).catch(() => undefined);
  });

  return (
    <form onSubmit={onSubmit} noValidate aria-label="Product details" className="flex flex-col gap-6">
      {archived ? (
        <p className="rounded-lg border border-dashed bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          This saree is archived, so its details can&apos;t be changed. Restore it to make changes.
        </p>
      ) : null}
      <FormErrorSummary control={form.control} />
      <fieldset disabled={archived} className="contents">
        <ProductFormSections form={form} mode="edit" currentCategory={product.category} archived={archived} />
      </fieldset>
      {archived ? null : (
        <FormActions
          control={form.control}
          isPending={save.isPending}
          submitLabel="Save changes"
          disabled={!isDirty}
          sticky
        >
          {isDirty ? (
            <Button type="button" variant="ghost" onClick={() => form.reset()} disabled={save.isPending}>
              <Undo2 aria-hidden="true" />
              Discard changes
            </Button>
          ) : (
            <span className="text-sm text-muted-foreground">No unsaved changes</span>
          )}
        </FormActions>
      )}
    </form>
  );
}
