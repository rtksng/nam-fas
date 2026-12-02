"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import Image from "next/image";
import * as React from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { FormSelectField } from "@/components/forms/choice-fields";
import { FormActions } from "@/components/forms/form-actions";
import { FormTextareaField } from "@/components/forms/text-field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { apiSend, applyApiFieldErrors, getErrorMessage } from "@/lib/http/client";
import { idSchema, requiredText } from "@/lib/validation/common";
import { PRODUCT_LIMITS } from "@/modules/products/products.rules";
import type { ProductDetailDto, ProductImageDto } from "@/modules/products/products.types";

import { productApiPath, refreshProductData, uploadImage } from "./catalog-api";
import { checkImageFile, IMAGE_ACCEPT, MAX_IMAGE_MB, uploadErrorMessage } from "./catalog-utils";
import { FormRootError } from "./form-root-error";

const imageDetailsSchema = z.object({
  altText: requiredText(PRODUCT_LIMITS.maxAltTextLength, "Photo description"),
  variantId: idSchema.nullable(),
});
type ImageDetailsInput = z.input<typeof imageDetailsSchema>;
type ImageDetails = z.output<typeof imageDetailsSchema>;

export interface ImageEditDialogProps {
  product: ProductDetailDto;
  image: ProductImageDto | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Edit a photo's description and variant, or replace the photo file. */
export function ImageEditDialog({ product, image, open, onOpenChange }: ImageEditDialogProps) {
  const [busy, setBusy] = React.useState(false);
  // Keep showing the last photo while the dialog animates closed.
  const [shown, setShown] = React.useState(image);
  if (image && image !== shown) setShown(image);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Edit photo</DialogTitle>
          <DialogDescription>
            Describe the photo for customers who can&apos;t see it, choose which variant it shows, or replace it.
          </DialogDescription>
        </DialogHeader>
        {shown ? (
          <ImageEditForm
            key={shown.id}
            product={product}
            image={shown}
            onBusyChange={setBusy}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ImageEditForm({
  product,
  image,
  onBusyChange,
  onClose,
}: {
  product: ProductDetailDto;
  image: ProductImageDto;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const variantOptions = product.variants
    .filter((variant) => !variant.isDefault && (variant.status !== "ARCHIVED" || variant.id === image.variantId))
    .map((variant) => ({
      value: variant.id,
      label: variant.status === "ARCHIVED" ? `${variant.name} (archived)` : variant.name,
    }));
  const form = useForm<ImageDetailsInput, unknown, ImageDetails>({
    resolver: zodResolver(imageDetailsSchema),
    defaultValues: { altText: image.altText, variantId: image.variantId },
  });

  const save = useMutation({
    mutationFn: (values: ImageDetails) =>
      apiSend<ProductImageDto>("PATCH", productApiPath(product.id, "images", image.id), values),
    onSuccess: async () => {
      await refreshProductData(queryClient, { productId: product.id });
      toast.success("Photo details saved");
      onClose();
    },
    onError: (error) => {
      if (!applyApiFieldErrors(form, error)) toast.error(getErrorMessage(error));
    },
  });

  const replace = useMutation({
    mutationFn: async (file: File) => {
      const uploaded = await uploadImage(file, "product");
      return apiSend<ProductImageDto>("PATCH", productApiPath(product.id, "images", image.id), {
        key: uploaded.key,
        width: uploaded.width,
        height: uploaded.height,
        sizeBytes: uploaded.sizeBytes,
      });
    },
    onSuccess: async () => {
      await refreshProductData(queryClient, { productId: product.id });
      toast.success("Photo replaced");
    },
    onError: (error) => toast.error(uploadErrorMessage(error)),
  });

  const busy = save.isPending || replace.isPending;
  React.useEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);
  React.useEffect(() => () => onBusyChange(false), [onBusyChange]);

  function pickReplacement(file: File | undefined) {
    if (!file) return;
    const problem = checkImageFile(file);
    if (problem) {
      toast.error(problem);
      return;
    }
    replace.mutate(file);
  }

  const onSubmit = form.handleSubmit(async (values) => {
    await save.mutateAsync(values).catch(() => undefined);
  });

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
        <span className="relative size-40 shrink-0 overflow-hidden rounded-lg bg-muted ring-1 ring-foreground/10">
          <Image src={image.thumbnailUrl} alt={image.altText} fill sizes="160px" unoptimized className="object-cover" />
          {replace.isPending ? (
            <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background/70 text-sm">
              <Spinner className="size-5" aria-hidden="true" />
              Replacing…
            </span>
          ) : null}
        </span>
        <div className="flex flex-col gap-2 text-sm text-muted-foreground">
          <p>
            {image.width} × {image.height} pixels
            {image.isPrimary ? " · primary photo" : ""}
          </p>
          <input
            ref={fileInputRef}
            type="file"
            accept={IMAGE_ACCEPT}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              pickReplacement(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
            onClick={() => fileInputRef.current?.click()}
            disabled={busy}
            aria-busy={replace.isPending || undefined}
          >
            {replace.isPending ? <Spinner aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
            {replace.isPending ? "Replacing photo…" : "Replace photo"}
          </Button>
          <p className="text-xs">Keeps its place and description. JPG, PNG, WebP or AVIF, at most {MAX_IMAGE_MB} MB.</p>
        </div>
      </div>

      <FormRootError control={form.control} />
      <FormTextareaField
        control={form.control}
        name="altText"
        id="photo-altText"
        label="Photo description"
        required
        rows={2}
        maxLength={PRODUCT_LIMITS.maxAltTextLength}
        showCount
        description="For example: Maroon Kanjivaram silk saree with a gold zari border, draped."
      />
      {variantOptions.length > 0 ? (
        <FormSelectField
          control={form.control}
          name="variantId"
          id="photo-variantId"
          label="Shows variant"
          options={variantOptions}
          noneLabel="All variants (general photo)"
          emptyValue={null}
          description="Link the photo to one colour or design, or leave it for all."
        />
      ) : null}
      <DialogFooter>
        <FormActions
          control={form.control}
          isPending={save.isPending}
          submitLabel="Save details"
          // Like Esc and the close button: the dialog stays open while a replacement photo uploads.
          onCancel={() => {
            if (!busy) onClose();
          }}
          disabled={replace.isPending}
          cancelDisabled={replace.isPending}
          className="w-full"
        />
      </DialogFooter>
    </form>
  );
}
