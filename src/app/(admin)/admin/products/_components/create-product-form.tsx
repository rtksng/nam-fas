"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useForm, useFormState } from "react-hook-form";
import { toast } from "sonner";

import { FormActions } from "@/components/forms/form-actions";
import { FormErrorSummary } from "@/components/forms/form-error-summary";
import { PageHeader } from "@/components/shared/page-header";
import { ROUTES } from "@/config/constants";
import { apiSend, applyApiFieldErrors, getErrorMessage } from "@/lib/http/client";
import type { ProductDetailDto } from "@/modules/products/products.types";

import { refreshProductData } from "./catalog-api";
import { ProductFormSections } from "./product-form-sections";
import {
  emptyProductFormValues,
  productCreateFormSchema,
  toCreateProductPayload,
  type ProductFormInput,
  type ProductFormValues,
} from "./product-form-values";
import { useUnsavedChangesWarning } from "./use-catalog-hooks";

/** "Add product" page: the product form; photos and variants are added on the product page afterwards. */
export function CreateProductPage() {
  return (
    <>
      <PageHeader
        title="Add product"
        description="Enter the saree's details, price and stock. You can add photos and variants (colours or designs) after saving."
        back={{ href: ROUTES.products, label: "All products" }}
        breadcrumbs={[{ label: "Products", href: ROUTES.products }, { label: "Add product" }]}
      />
      <CreateProductForm />
    </>
  );
}

function CreateProductForm() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const form = useForm<ProductFormInput, unknown, ProductFormValues>({
    resolver: zodResolver(productCreateFormSchema),
    defaultValues: emptyProductFormValues(),
    mode: "onTouched",
  });
  const { isDirty } = useFormState({ control: form.control });

  const create = useMutation({
    mutationFn: (values: ProductFormValues) =>
      apiSend<ProductDetailDto>("POST", "/products", toCreateProductPayload(values)),
    onSuccess: async (product) => {
      await refreshProductData(queryClient, { product, categories: true });
      toast.success(`${product.name} was added`, {
        description: `Product code ${product.productCode}. Next, add photos of the saree.`,
      });
      router.push(`${ROUTES.products}/${product.id}?tab=images`);
    },
    onError: (error) => {
      if (!applyApiFieldErrors(form, error)) toast.error(getErrorMessage(error));
    },
  });

  // Leaving with unsaved input asks for confirmation (not after a successful save: we navigate away).
  useUnsavedChangesWarning(isDirty && !create.isSuccess);

  const onSubmit = form.handleSubmit(async (values) => {
    await create.mutateAsync(values).catch(() => undefined);
  });

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6" aria-label="New product">
      <FormErrorSummary control={form.control} />
      <ProductFormSections form={form} mode="create" />
      <FormActions
        control={form.control}
        isPending={create.isPending || create.isSuccess}
        submitLabel="Save product"
        pendingLabel={create.isSuccess ? "Opening product…" : "Saving…"}
        cancelHref={ROUTES.products}
        sticky
      />
    </form>
  );
}
