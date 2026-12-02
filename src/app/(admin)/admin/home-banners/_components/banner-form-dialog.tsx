"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ImagePlus, RefreshCw } from "lucide-react";
import Image from "next/image";
import * as React from "react";
import { useController, useForm, type Control } from "react-hook-form";
import { toast } from "sonner";

import { FormSwitchField } from "@/components/forms/choice-fields";
import { FieldFrame, getFieldIds } from "@/components/forms/field-frame";
import { FormActions } from "@/components/forms/form-actions";
import { FormTextField } from "@/components/forms/text-field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldGroup } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { apiSend, applyApiFieldErrors, getErrorMessage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { HOME_BANNER_LIMITS } from "@/modules/home-banners/home-banners.rules";
import { createHomeBannerSchema } from "@/modules/home-banners/home-banners.schemas";
import type { HomeBannerDto } from "@/modules/home-banners/home-banners.types";

import { categoryOptionsQuery, uploadImage } from "../../products/_components/catalog-api";
import {
  checkImageFile,
  IMAGE_ACCEPT,
  MAX_IMAGE_MB,
  uploadErrorMessage,
} from "../../products/_components/catalog-utils";
import { FormRootError } from "../../products/_components/form-root-error";
import {
  bannerToFormValues,
  type BannerFormInput,
  type BannerFormValues,
  emptyBannerFormValues,
  QUICK_LINKS,
  toCreateBannerPayload,
  toUpdateBannerPayload,
} from "./banner-form-values";

/** The banner's picture: upload (purpose "banner") with a wide preview, or replace it. */
function BannerImageField({
  control,
  initialPreviewUrl,
  onUploadingChange,
}: {
  control: Control<BannerFormInput, unknown, BannerFormValues>;
  initialPreviewUrl: string | null;
  onUploadingChange: (uploading: boolean) => void;
}) {
  const {
    field: { value, onChange, ref },
    fieldState,
  } = useController({ control, name: "imageKey" });
  const ids = getFieldIds("imageKey", "banner-image");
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
      const uploaded = await uploadImage(file, "banner");
      onChange(uploaded.key);
      setPreviewUrl(uploaded.url);
    } catch (caught) {
      setUploadError(uploadErrorMessage(caught));
    } finally {
      setUploading(false);
      onUploadingChange(false);
    }
  }

  const hasImage = Boolean(value) && previewUrl !== null;
  const buttonLabel = uploading ? "Uploading…" : hasImage ? "Replace picture" : "Upload picture";
  return (
    <FieldFrame
      control={control}
      name="imageKey"
      ids={ids}
      label="Picture"
      required
      description={`A landscape photo, about 2400 × 1600 pixels, with the main subject in its right half: the website shows the title beside it and crops the photo to fit phones and wide screens. JPG, PNG, WebP or AVIF, at most ${MAX_IMAGE_MB} MB.`}
      error={error}
    >
      <div className="flex flex-col gap-3">
        <span className="relative flex aspect-[2.3/1] w-full items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground ring-1 ring-foreground/10">
          {hasImage && previewUrl ? (
            <Image
              src={previewUrl}
              alt="Banner picture preview"
              fill
              sizes="480px"
              unoptimized
              className="object-cover"
            />
          ) : (
            <ImagePlus className="size-7" aria-hidden="true" />
          )}
          {uploading ? (
            <span className="absolute inset-0 flex items-center justify-center bg-background/70">
              <Spinner className="size-5" aria-hidden="true" />
            </span>
          ) : null}
        </span>
        <div>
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
        </div>
      </div>
    </FieldFrame>
  );
}

/** One-click choices for the page a banner opens. */
function QuickLinks({ onPick }: { onPick: (href: string) => void }) {
  const categories = useQuery(categoryOptionsQuery());
  const links = [
    ...QUICK_LINKS,
    ...(Array.isArray(categories.data) ? [] : (categories.data?.data ?? []))
      .filter((category) => category.status === "ACTIVE")
      .map((category) => ({ label: category.name, href: `/category/${category.slug}` })),
  ];
  return (
    <div className="flex flex-wrap gap-1.5" aria-label="Pages to link to">
      {links.map((link) => (
        <Button key={link.href} type="button" variant="outline" size="xs" onClick={() => onPick(link.href)}>
          {link.label}
        </Button>
      ))}
    </div>
  );
}

function BannerForm({
  banner,
  onBusyChange,
  onSaved,
  onCancel,
}: {
  banner: HomeBannerDto | null;
  onBusyChange: (busy: boolean) => void;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [uploading, setUploading] = React.useState(false);
  const form = useForm<BannerFormInput, unknown, BannerFormValues>({
    resolver: zodResolver(createHomeBannerSchema),
    defaultValues: banner ? bannerToFormValues(banner) : emptyBannerFormValues(),
  });

  const save = useMutation({
    mutationFn: (values: BannerFormValues) =>
      banner
        ? apiSend<HomeBannerDto>(
            "PATCH",
            `/home-banners/${encodeURIComponent(banner.id)}`,
            toUpdateBannerPayload(values, banner),
          )
        : apiSend<HomeBannerDto>("POST", "/home-banners", toCreateBannerPayload(values)),
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.homeBanners.all() });
      toast.success(banner ? "Banner saved" : `Banner “${saved.title}” added`);
      onSaved();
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
        event.stopPropagation();
        void submit(event);
      }}
    >
      <FormRootError control={form.control} />
      <FieldGroup>
        <BannerImageField
          control={form.control}
          initialPreviewUrl={banner?.imageUrl ?? null}
          onUploadingChange={setUploading}
        />
        <FormTextField
          control={form.control}
          name="title"
          id="banner-title"
          label="Title"
          required
          placeholder="e.g. The Wedding Edit"
          maxLength={HOME_BANNER_LIMITS.titleMaxLength}
        />
        <FormTextField
          control={form.control}
          name="subtitle"
          id="banner-subtitle"
          label="Line under the title"
          optional
          placeholder="e.g. Handwoven silks for the big day"
          maxLength={HOME_BANNER_LIMITS.subtitleMaxLength}
        />
        <div className="flex flex-col gap-2">
          <FormTextField
            control={form.control}
            name="linkUrl"
            id="banner-linkUrl"
            label="Opens"
            required
            placeholder="/sarees"
            description="The page of your website the button opens: pick one below, or type a page address starting with /."
            maxLength={HOME_BANNER_LIMITS.linkMaxLength}
            autoComplete="off"
          />
          <QuickLinks onPick={(href) => form.setValue("linkUrl", href, { shouldDirty: true, shouldValidate: true })} />
        </div>
        <FormTextField
          control={form.control}
          name="buttonLabel"
          id="banner-buttonLabel"
          label="Button text"
          required
          placeholder="Shop now"
          maxLength={HOME_BANNER_LIMITS.buttonLabelMaxLength}
        />
        <FormSwitchField
          control={form.control}
          name="isActive"
          id="banner-isActive"
          label="Show on the home page"
          description="Hidden banners stay here, ready to show again."
        />
      </FieldGroup>
      <DialogFooter>
        <FormActions
          control={form.control}
          isPending={save.isPending}
          submitLabel={banner ? "Save banner" : "Add banner"}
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

/** Add or edit a home page banner in a dialog. */
export function BannerFormDialog({
  open,
  onOpenChange,
  banner,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  banner: HomeBannerDto | null;
}) {
  const [busy, setBusy] = React.useState(false);
  const [shown, setShown] = React.useState(banner);
  if (open && banner !== shown) setShown(banner);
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
          <DialogTitle>{shown ? `Edit banner “${shown.title}”` : "New banner"}</DialogTitle>
          <DialogDescription>
            Banners are the big pictures at the top of your website&apos;s home page. They take turns, in the order of
            this list.
          </DialogDescription>
        </DialogHeader>
        <BannerForm
          key={shown?.id ?? "new"}
          banner={shown}
          onBusyChange={setBusy}
          onSaved={() => onOpenChange(false)}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
