"use client";

import { ImageIcon, Trash, Upload } from "lucide-react";
import Image from "next/image";
import * as React from "react";
import { useController, type Control } from "react-hook-form";

import { useFieldSummaryEntry } from "@/components/forms/field-registry";
import { fieldIdFor } from "@/components/forms/form-errors";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldTitle } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { UPLOAD_LIMITS } from "@/config/constants";
import { apiUpload, getErrorMessage } from "@/lib/http/client";

import type { SettingsFormOutput, SettingsFormValues } from "./settings-form-model";

/** POST /uploads response (only the fields used here). */
interface UploadedImage {
  key: string;
  url: string;
}

const ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif"];
const MAX_MEGABYTES = Math.round(UPLOAD_LIMITS.maxImageBytes / 1024 / 1024);

export interface LogoFieldProps {
  control: Control<SettingsFormValues, unknown, SettingsFormOutput>;
  /** The logo saved in the settings (shown until it is replaced or removed). */
  savedLogoKey: string | null;
  savedLogoUrl: string | null;
  shopName: string;
  /** Tells the form an upload is running (saving waits for it). */
  onUploadingChange: (uploading: boolean) => void;
}

/**
 * Shop logo: upload (purpose "logo") → preview → the new key is saved with the form; Remove clears it.
 * Nothing changes for the shop until the form is saved.
 */
export function LogoField({ control, savedLogoKey, savedLogoUrl, shopName, onUploadingChange }: LogoFieldProps) {
  // Destructured: the compiler treats an object whose `ref` is passed on as a ref (react-hooks/refs).
  const {
    field: { ref: fieldRef, value: logoKey, onChange: fieldOnChange },
    fieldState,
  } = useController({ control, name: "logoKey" });
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [uploadedUrls, setUploadedUrls] = React.useState<Record<string, string>>({});
  const [uploadError, setUploadError] = React.useState<string | null>(null);
  const [uploading, setUploading] = React.useState(false);
  const titleId = React.useId();
  const descriptionId = `${titleId}-description`;
  const errorId = `${titleId}-error`;

  const previewUrl = logoKey ? (uploadedUrls[logoKey] ?? (logoKey === savedLogoKey ? savedLogoUrl : null)) : null;
  const error = uploadError ?? fieldState.error?.message;
  const isNew = Boolean(logoKey && logoKey !== savedLogoKey);
  const isRemoved = Boolean(!logoKey && savedLogoKey);
  useFieldSummaryEntry(control, "logoKey", "Logo", error);

  function setBusy(busy: boolean) {
    setUploading(busy);
    onUploadingChange(busy);
  }

  async function upload(file: File) {
    setUploadError(null);
    if (!ACCEPTED_TYPES.includes(file.type)) {
      setUploadError("Choose a JPEG, PNG, WebP or AVIF image.");
      return;
    }
    if (file.size > UPLOAD_LIMITS.maxImageBytes) {
      setUploadError(`This image is too large. Choose one up to ${MAX_MEGABYTES} MB.`);
      return;
    }
    const body = new FormData();
    body.append("file", file);
    body.append("purpose", "logo");
    setBusy(true);
    try {
      const image = await apiUpload<UploadedImage>("/uploads", body);
      setUploadedUrls((current) => ({ ...current, [image.key]: image.url }));
      fieldOnChange(image.key);
    } catch (uploadFailure) {
      setUploadError(getErrorMessage(uploadFailure, "The logo could not be uploaded. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Field
      role="group"
      aria-labelledby={titleId}
      aria-describedby={error ? `${descriptionId} ${errorId}` : descriptionId}
      data-invalid={error ? true : undefined}
      className="sm:col-span-2"
    >
      <FieldTitle id={titleId}>Logo</FieldTitle>
      <div className="flex flex-wrap items-center gap-4">
        <div className="relative flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-card">
          {previewUrl ? (
            <Image
              src={previewUrl}
              alt={`${shopName} logo${isNew ? " (not saved yet)" : ""}`}
              fill
              unoptimized
              sizes="80px"
              className="object-contain p-1"
            />
          ) : (
            <>
              <ImageIcon className="size-6 text-muted-foreground" aria-hidden="true" />
              <span className="sr-only">No logo</span>
            </>
          )}
          {uploading ? (
            <span className="absolute inset-0 flex items-center justify-center bg-background/70">
              <Spinner aria-hidden="true" />
            </span>
          ) : null}
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <Button
              ref={fieldRef}
              id={fieldIdFor("logoKey")}
              type="button"
              variant="outline"
              size="sm"
              disabled={uploading}
              aria-busy={uploading || undefined}
              onClick={() => inputRef.current?.click()}
            >
              {uploading ? <Spinner aria-hidden="true" /> : <Upload aria-hidden="true" />}
              {uploading ? "Uploading…" : logoKey ? "Replace logo" : "Upload logo"}
            </Button>
            {logoKey ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={uploading}
                onClick={() => {
                  setUploadError(null);
                  fieldOnChange(null);
                }}
              >
                <Trash aria-hidden="true" />
                Remove
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {uploading
              ? "Uploading the logo…"
              : isNew
                ? "New logo ready — save your changes to use it."
                : isRemoved
                  ? "The logo will be removed when you save your changes."
                  : null}
          </p>
        </div>
      </div>
      <FieldDescription id={descriptionId}>
        Shown in the sidebar and on the sign-in page. JPEG, PNG, WebP or AVIF, up to {MAX_MEGABYTES} MB; a square image
        works best.
      </FieldDescription>
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPTED_TYPES.join(",")}
        hidden
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void upload(file);
        }}
      />
    </Field>
  );
}
