"use client";

import { ImagePlus, RefreshCw, Trash } from "lucide-react";
import Image from "next/image";
import * as React from "react";
import { useController, type Control } from "react-hook-form";

import { FieldFrame, getFieldIds } from "@/components/forms/field-frame";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import { uploadImage } from "../../_components/catalog-api";
import { checkImageFile, IMAGE_ACCEPT, MAX_IMAGE_MB, uploadErrorMessage } from "../../_components/catalog-utils";
import type { CategoryFormInput, CategoryFormValues } from "./category-form-values";

export interface CategoryImageFieldProps {
  control: Control<CategoryFormInput, unknown, CategoryFormValues>;
  /** URL of the image the category has now (edit). */
  initialPreviewUrl: string | null;
  /** Reports an upload in progress (the dialog can't be saved meanwhile). */
  onUploadingChange: (uploading: boolean) => void;
}

/** Category image: upload (purpose "category") with preview, replace or remove. Stores the storage key. */
export function CategoryImageField({ control, initialPreviewUrl, onUploadingChange }: CategoryImageFieldProps) {
  const {
    field: { value, onChange, ref },
    fieldState,
  } = useController({ control, name: "imageKey" });
  const ids = getFieldIds("imageKey", "category-image");
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [previewUrl, setPreviewUrl] = React.useState<string | null>(value ? initialPreviewUrl : null);
  const [uploading, setUploading] = React.useState(false);
  const [uploadError, setUploadError] = React.useState<string | null>(null);
  const error = uploadError ?? fieldState.error?.message;

  async function pick(file: File | undefined) {
    if (!file) return;
    const problem = checkImageFile(file);
    if (problem) {
      setUploadError(problem);
      return;
    }
    setUploadError(null);
    setUploading(true);
    onUploadingChange(true);
    try {
      const uploaded = await uploadImage(file, "category");
      onChange(uploaded.key);
      setPreviewUrl(uploaded.thumbnailUrl);
    } catch (caught) {
      setUploadError(uploadErrorMessage(caught));
    } finally {
      setUploading(false);
      onUploadingChange(false);
    }
  }

  const hasImage = Boolean(value) && previewUrl !== null;
  const buttonLabel = uploading ? "Uploading…" : hasImage ? "Replace image" : "Upload image";

  return (
    <FieldFrame
      control={control}
      name="imageKey"
      ids={ids}
      label="Image"
      optional
      description={`Shown for this category on your website (home page and menu). JPG, PNG, WebP or AVIF, at most ${MAX_IMAGE_MB} MB.`}
      error={error}
    >
      <div className="flex items-center gap-4">
        <span className="relative flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground ring-1 ring-foreground/10">
          {hasImage && previewUrl ? (
            <Image
              src={previewUrl}
              alt="Category image preview"
              fill
              sizes="96px"
              unoptimized
              className="object-cover"
            />
          ) : (
            <ImagePlus className="size-6" aria-hidden="true" />
          )}
          {uploading ? (
            <span className="absolute inset-0 flex items-center justify-center bg-background/70">
              <Spinner className="size-5" aria-hidden="true" />
            </span>
          ) : null}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={inputRef}
            type="file"
            accept={IMAGE_ACCEPT}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              void pick(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          <Button
            ref={ref}
            id={ids.id}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            // The field label points at this button and would otherwise replace its name ("Image").
            aria-label={buttonLabel}
            aria-describedby={error ? ids.errorId : ids.descriptionId}
            aria-invalid={error ? true : undefined}
          >
            {uploading ? (
              <Spinner aria-hidden="true" />
            ) : hasImage ? (
              <RefreshCw aria-hidden="true" />
            ) : (
              <ImagePlus aria-hidden="true" />
            )}
            {buttonLabel}
          </Button>
          {hasImage && !uploading ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-destructive"
              onClick={() => {
                onChange(null);
                setPreviewUrl(null);
                setUploadError(null);
              }}
            >
              <Trash aria-hidden="true" />
              Remove
              <span className="sr-only"> image</span>
            </Button>
          ) : null}
        </div>
      </div>
    </FieldFrame>
  );
}
