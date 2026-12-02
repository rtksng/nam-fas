"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";

import { FormSelectField } from "@/components/forms/choice-fields";
import { FormActions } from "@/components/forms/form-actions";
import { FormNumberField } from "@/components/forms/numeric-fields";
import { FormTextareaField, FormTextField } from "@/components/forms/text-field";
import { CATEGORY_STATUS_LABELS } from "@/components/shared/labels";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldGroup } from "@/components/ui/field";
import { apiSend, applyApiFieldErrors, getErrorMessage } from "@/lib/http/client";
import { CATEGORY_LIMITS, EDITABLE_CATEGORY_STATUSES } from "@/modules/categories/categories.rules";
import { createCategorySchema } from "@/modules/categories/categories.schemas";
import type { CategoryDto } from "@/modules/categories/categories.types";

import { refreshCategoryData } from "../../_components/catalog-api";
import { FormRootError } from "../../_components/form-root-error";
import { CategoryImageField } from "./category-image-field";
import {
  categoryToFormValues,
  emptyCategoryFormValues,
  toCreateCategoryPayload,
  toUpdateCategoryPayload,
  type CategoryFormInput,
  type CategoryFormValues,
} from "./category-form-values";

const STATUS_OPTIONS = EDITABLE_CATEGORY_STATUSES.map((value) => ({ value, label: CATEGORY_STATUS_LABELS[value] }));
const toSlug = (value: string) => value.toLowerCase().replace(/\s+/g, "-");

export interface CategoryFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Category to edit; omit to create a new one. */
  category?: CategoryDto | null;
  /** Called with the saved category before the dialog closes. */
  onSaved?: (category: CategoryDto) => void;
}

/** Create or edit a category in a dialog (name, web address, description, image, display order, status). */
export function CategoryFormDialog({ open, onOpenChange, category, onSaved }: CategoryFormDialogProps) {
  const [busy, setBusy] = React.useState(false);
  // Keep the category shown while the dialog animates closed.
  const [shown, setShown] = React.useState(category ?? null);
  if (open && (category ?? null) !== shown) setShown(category ?? null);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{shown ? `Edit category ${shown.name}` : "New category"}</DialogTitle>
          <DialogDescription>
            Categories group your sarees, for example &ldquo;Silk Sarees&rdquo; or &ldquo;Bridal Sarees&rdquo;.
          </DialogDescription>
        </DialogHeader>
        <CategoryForm
          key={shown?.id ?? "new"}
          category={shown}
          onBusyChange={setBusy}
          onSaved={(saved) => {
            onSaved?.(saved);
            onOpenChange(false);
          }}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function CategoryForm({
  category,
  onBusyChange,
  onSaved,
  onCancel,
}: {
  category: CategoryDto | null;
  onBusyChange: (busy: boolean) => void;
  onSaved: (category: CategoryDto) => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [uploading, setUploading] = React.useState(false);
  const form = useForm<CategoryFormInput, unknown, CategoryFormValues>({
    resolver: zodResolver(createCategorySchema),
    defaultValues: category ? categoryToFormValues(category) : emptyCategoryFormValues(),
  });

  const save = useMutation({
    mutationFn: (values: CategoryFormValues) =>
      category
        ? apiSend<CategoryDto>(
            "PATCH",
            `/categories/${encodeURIComponent(category.id)}`,
            toUpdateCategoryPayload(values, category),
          )
        : apiSend<CategoryDto>("POST", "/categories", toCreateCategoryPayload(values)),
    onSuccess: async (saved) => {
      await refreshCategoryData(queryClient);
      toast.success(category ? "Category saved" : `Category ${saved.name} created`);
      onSaved(saved);
    },
    onError: (error) => {
      if (!applyApiFieldErrors(form, error)) toast.error(getErrorMessage(error));
    },
  });

  const busy = save.isPending || uploading;
  React.useEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);
  React.useEffect(() => () => onBusyChange(false), [onBusyChange]);

  const submit = form.handleSubmit(async (values) => {
    await save.mutateAsync(values).catch(() => undefined);
  });

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        // This dialog can be opened from inside the product form: never submit that form too.
        event.stopPropagation();
        void submit(event);
      }}
    >
      <FormRootError control={form.control} />
      <FieldGroup>
        <FormTextField
          control={form.control}
          name="name"
          id="category-name"
          label="Name"
          required
          placeholder="e.g. Silk Sarees"
          maxLength={CATEGORY_LIMITS.nameMaxLength}
        />
        <FormTextField
          control={form.control}
          name="slug"
          id="category-slug"
          label="Web address name"
          optional
          placeholder="e.g. silk-sarees"
          description={
            category
              ? "Used in links of your future online store. It stays when you rename the category, so links keep working. Clear it to make a new one from the name."
              : "Used in links of your future online store. Leave blank and it is made from the name."
          }
          transform={toSlug}
          maxLength={CATEGORY_LIMITS.slugMaxLength}
          autoComplete="off"
        />
        <FormTextareaField
          control={form.control}
          name="description"
          id="category-description"
          label="Description"
          optional
          rows={3}
          maxLength={CATEGORY_LIMITS.descriptionMaxLength}
        />
        <CategoryImageField
          control={form.control}
          initialPreviewUrl={category?.thumbnailUrl ?? category?.imageUrl ?? null}
          onUploadingChange={setUploading}
        />
        <div className="grid gap-5 sm:grid-cols-2">
          <FormNumberField
            control={form.control}
            name="displayOrder"
            id="category-displayOrder"
            label="Display order"
            placeholder="0"
            description="Lower numbers are listed first."
          />
          <FormSelectField
            control={form.control}
            name="status"
            id="category-status"
            label="Status"
            options={STATUS_OPTIONS}
            description="Inactive categories are hidden from customers."
          />
        </div>
      </FieldGroup>
      <DialogFooter>
        <FormActions
          control={form.control}
          isPending={save.isPending}
          submitLabel={category ? "Save category" : "Create category"}
          // Like Esc and the close button: the dialog stays open while the image uploads.
          onCancel={() => {
            if (!busy) onCancel();
          }}
          disabled={uploading}
          cancelDisabled={uploading}
          className="w-full"
        />
      </DialogFooter>
    </form>
  );
}
