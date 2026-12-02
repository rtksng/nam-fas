"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ImagePlus, Pencil, RotateCw, Star, Trash, TriangleAlert, X } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { ImageThumb } from "@/components/shared/image-thumb";
import { SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { UPLOAD_LIMITS } from "@/config/constants";
import { apiSend, getErrorMessage, isApiError } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import type { ProductDetailDto, ProductImageDto } from "@/modules/products/products.types";

import { productApiPath, refreshProductData, uploadImage } from "./catalog-api";
import {
  applyImageOrder,
  checkImageFile,
  formatFileSize,
  IMAGE_ACCEPT,
  MAX_IMAGE_MB,
  moveItem,
  uploadErrorMessage,
} from "./catalog-utils";
import { ImageEditDialog } from "./image-edit-dialog";
import { useUnsavedChangesWarning } from "./use-catalog-hooks";

const MAX_IMAGES = UPLOAD_LIMITS.maxImagesPerProduct;

interface PendingUpload {
  id: string;
  file: File;
  previewUrl: string;
  status: "queued" | "uploading" | "saving" | "failed";
  error?: string;
}

/**
 * Upload queue: the ref is the source of truth (read by the async upload loop), the state is the
 * rendered copy. Every change goes through `change()` so both stay in step.
 */
function useUploadQueue() {
  const queueRef = React.useRef<PendingUpload[]>([]);
  const [uploads, setUploads] = React.useState<PendingUpload[]>([]);
  const change = React.useCallback((update: (current: PendingUpload[]) => PendingUpload[]) => {
    queueRef.current = update(queueRef.current);
    setUploads(queueRef.current);
  }, []);
  // Release local previews when the tab unmounts.
  React.useEffect(
    () => () => {
      for (const upload of queueRef.current) URL.revokeObjectURL(upload.previewUrl);
    },
    [],
  );
  return { uploads, queueRef, change };
}

/** "Photos" tab: upload, order (first = primary), describe, assign to a variant, replace and delete photos. */
export function ProductImages({ product }: { product: ProductDetailDto }) {
  const queryClient = useQueryClient();
  const readOnly = product.status === "ARCHIVED";
  const images = product.images;
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const addButtonRef = React.useRef<HTMLButtonElement>(null);
  const focusAddButton = React.useRef(false);
  const { uploads, queueRef, change } = useUploadQueue();
  const [announcement, setAnnouncement] = React.useState("");
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [dragging, setDragging] = React.useState(false);
  const processing = React.useRef(false);
  const nextUploadId = React.useRef(0);

  const namedVariants = product.variants.filter((variant) => !variant.isDefault);
  const variantNames = new Map(namedVariants.map((variant) => [variant.id, variant.name]));
  const activeUploads = uploads.filter((upload) => upload.status !== "failed").length;
  const freeSlots = Math.max(0, MAX_IMAGES - images.length - activeUploads);
  const editing = editingId ? (images.find((image) => image.id === editingId) ?? null) : null;

  // Reloading or closing the page would stop the uploads.
  useUnsavedChangesWarning(activeUploads > 0);

  // A deleted photo's row (with the focused button) is gone: continue from "Add photos".
  React.useEffect(() => {
    if (!focusAddButton.current) return;
    focusAddButton.current = false;
    addButtonRef.current?.focus();
  }, [images.length]);

  const setUploadState = React.useCallback(
    (id: string, patch: Partial<PendingUpload>) =>
      change((current) => current.map((upload) => (upload.id === id ? { ...upload, ...patch } : upload))),
    [change],
  );

  const removeUpload = React.useCallback(
    (id: string) =>
      change((current) => {
        const upload = current.find((item) => item.id === id);
        if (upload) URL.revokeObjectURL(upload.previewUrl);
        return current.filter((item) => item.id !== id);
      }),
    [change],
  );

  /** Uploads queued photos one at a time (keeps their order and stays within the upload rate limit). */
  const processQueue = React.useCallback(async () => {
    if (processing.current) return;
    processing.current = true;
    try {
      for (;;) {
        const next = queueRef.current.find((upload) => upload.status === "queued");
        if (!next) break;
        setUploadState(next.id, { status: "uploading", error: undefined });
        try {
          const uploaded = await uploadImage(next.file, "product");
          setUploadState(next.id, { status: "saving" });
          await apiSend<ProductImageDto>("POST", productApiPath(product.id, "images"), {
            key: uploaded.key,
            width: uploaded.width,
            height: uploaded.height,
            sizeBytes: uploaded.sizeBytes,
          });
          await refreshProductData(queryClient, { productId: product.id });
          removeUpload(next.id);
          setAnnouncement(`${next.file.name} added.`);
        } catch (error) {
          const message = uploadErrorMessage(error);
          setUploadState(next.id, { status: "failed", error: message });
          setAnnouncement(`${next.file.name} could not be added. ${message}`);
        }
      }
    } finally {
      processing.current = false;
    }
  }, [product.id, queryClient, queueRef, removeUpload, setUploadState]);

  function addFiles(fileList: FileList | File[]) {
    if (readOnly) return;
    const files = Array.from(fileList);
    if (files.length === 0) return;
    const accepted: PendingUpload[] = [];
    const problems: string[] = [];
    for (const file of files) {
      const problem = checkImageFile(file);
      if (problem) {
        problems.push(problem);
        continue;
      }
      if (accepted.length >= freeSlots) {
        problems.push(
          freeSlots === 0
            ? `A product can have up to ${MAX_IMAGES} photos. Delete a photo to add another.`
            : `Only ${freeSlots} more photo${freeSlots === 1 ? "" : "s"} can be added (up to ${MAX_IMAGES} per product).`,
        );
        break;
      }
      nextUploadId.current += 1;
      accepted.push({
        id: `upload-${nextUploadId.current}`,
        file,
        previewUrl: URL.createObjectURL(file),
        status: "queued",
      });
    }
    if (problems.length > 0) {
      const skipped = problems.length - 1;
      toast.error(problems[0], skipped > 0 ? { description: `${skipped} more file(s) were skipped.` } : undefined);
    }
    if (accepted.length === 0) return;
    change((current) => [...current, ...accepted]);
    setAnnouncement(`Uploading ${accepted.length} photo${accepted.length === 1 ? "" : "s"}…`);
    void processQueue();
  }

  function retryUpload(id: string) {
    setUploadState(id, { status: "queued", error: undefined });
    void processQueue();
  }

  // ── Reordering (optimistic; requests run one after another) ──
  const detailKey = queryKeys.products.detail(product.id);
  const reorderKey = ["products", "image-order", product.id] as const;
  const reorder = useMutation({
    mutationKey: reorderKey,
    scope: { id: `product-image-order-${product.id}` },
    mutationFn: (imageIds: string[]) =>
      apiSend<ProductImageDto[]>("PUT", productApiPath(product.id, "images", "order"), { imageIds }),
    onMutate: async (imageIds) => {
      await queryClient.cancelQueries({ queryKey: detailKey });
      queryClient.setQueryData<ProductDetailDto>(detailKey, (current) =>
        current ? { ...current, images: applyImageOrder(current.images, imageIds) } : current,
      );
    },
    onError: (error) => {
      // 400 = the photos changed meanwhile (added or deleted), so the list sent was not complete.
      toast.error(
        isApiError(error, "VALIDATION_ERROR")
          ? "The photos changed while you were moving them. The list has been refreshed, please try again."
          : getErrorMessage(error, "The new photo order could not be saved."),
      );
    },
    onSettled: async (_data, error) => {
      // Sync with the server once the last queued move has finished (or right away after a failure).
      if (error || queryClient.isMutating({ mutationKey: reorderKey }) <= 1) {
        await refreshProductData(queryClient, { productId: product.id });
      }
    },
  });

  function move(image: ProductImageDto, to: number) {
    const ids = images.map((item) => item.id);
    const from = ids.indexOf(image.id);
    if (from < 0 || to === from || to < 0 || to >= ids.length) return;
    reorder.mutate(moveItem(ids, from, to));
    setAnnouncement(
      to === 0
        ? "Photo moved to position 1. It is now the primary photo."
        : `Photo moved to position ${to + 1} of ${ids.length}.`,
    );
  }

  async function deleteImage(image: ProductImageDto) {
    await apiSend("DELETE", productApiPath(product.id, "images", image.id));
    focusAddButton.current = true;
    await refreshProductData(queryClient, { productId: product.id });
    toast.success("Photo deleted");
    setAnnouncement("Photo deleted.");
  }

  const canAdd = !readOnly && freeSlots > 0;

  return (
    <SectionCard
      title="Photos"
      description={
        readOnly
          ? "This saree is archived. Restore it to change its photos."
          : `The first photo is the primary photo, shown in lists and on orders. Up to ${MAX_IMAGES} photos of at most ${MAX_IMAGE_MB} MB each.`
      }
      actions={
        readOnly ? null : (
          <Button ref={addButtonRef} onClick={() => fileInputRef.current?.click()} disabled={!canAdd}>
            <ImagePlus aria-hidden="true" />
            Add photos
          </Button>
        )
      }
    >
      <input
        ref={fileInputRef}
        type="file"
        accept={IMAGE_ACCEPT}
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          if (event.target.files) addFiles(event.target.files);
          event.target.value = "";
        }}
      />
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>

      <div className="flex flex-col gap-4">
        {images.length > 0 ? (
          <ol className="flex flex-col divide-y rounded-lg border" aria-label="Photos in display order">
            {images.map((image, index) => (
              <ImageRow
                key={image.id}
                image={image}
                index={index}
                total={images.length}
                variantName={image.variantId ? variantNames.get(image.variantId) : undefined}
                readOnly={readOnly}
                onMove={(to) => move(image, to)}
                onEdit={() => setEditingId(image.id)}
                onDelete={() => deleteImage(image)}
              />
            ))}
          </ol>
        ) : null}

        {uploads.length > 0 ? (
          <ul className="flex flex-col divide-y rounded-lg border border-dashed" aria-label="Photos being added">
            {uploads.map((upload) => (
              <PendingUploadRow
                key={upload.id}
                upload={upload}
                onRetry={() => retryUpload(upload.id)}
                onDismiss={() => removeUpload(upload.id)}
              />
            ))}
          </ul>
        ) : null}

        {readOnly ? (
          images.length === 0 ? (
            <p className="text-sm text-muted-foreground">This saree has no photos.</p>
          ) : null
        ) : canAdd ? (
          <div
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return;
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              addFiles(event.dataTransfer.files);
            }}
            className={cn(
              "flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center transition-colors",
              dragging ? "border-primary bg-primary/5" : "bg-muted/30",
            )}
          >
            <ImagePlus className="size-6 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm font-medium">
              {images.length === 0 ? "No photos yet. Add the first one." : "Add more photos"}
            </p>
            <p className="max-w-md text-xs text-muted-foreground">
              Choose photos or drop them here. JPG, PNG, WebP or AVIF, at most {MAX_IMAGE_MB} MB each. You can add{" "}
              {freeSlots} more.
            </p>
            <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
              Choose photos
            </Button>
          </div>
        ) : (
          <p className="rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground">
            This saree has the maximum of {MAX_IMAGES} photos. Delete a photo to add another.
          </p>
        )}
      </div>

      <ImageEditDialog
        product={product}
        image={editing}
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditingId(null);
        }}
      />
    </SectionCard>
  );
}

function ImageRow({
  image,
  index,
  total,
  variantName,
  readOnly,
  onMove,
  onEdit,
  onDelete,
}: {
  image: ProductImageDto;
  index: number;
  total: number;
  variantName?: string;
  readOnly: boolean;
  onMove: (to: number) => void;
  onEdit: () => void;
  onDelete: () => Promise<void>;
}) {
  const position = index + 1;
  const upRef = React.useRef<HTMLButtonElement>(null);
  const downRef = React.useRef<HTMLButtonElement>(null);
  const editRef = React.useRef<HTMLButtonElement>(null);
  const focusAfterMove = React.useRef<"up" | "down" | "edit" | null>(null);
  const isFirst = index === 0;
  const isLast = index === total - 1;

  // Re-ordering moves rows in the DOM, which drops keyboard focus, and at the top or bottom the pressed
  // button is disabled or removed: once the photo has moved, focus the matching button of the same photo.
  React.useEffect(() => {
    const target = focusAfterMove.current;
    if (!target) return;
    focusAfterMove.current = null;
    (target === "up" ? upRef : target === "down" ? downRef : editRef).current?.focus();
  }, [index]);

  function moveAndKeepFocus(to: number, direction: "up" | "down" | "first") {
    if (direction === "first") focusAfterMove.current = "edit";
    else if (direction === "up") focusAfterMove.current = to === 0 ? "down" : "up";
    else focusAfterMove.current = to === total - 1 ? "up" : "down";
    onMove(to);
  }

  return (
    <li className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span
          className="w-5 shrink-0 text-center text-sm font-medium text-muted-foreground tabular-nums"
          aria-hidden="true"
        >
          {position}
        </span>
        {/* The description is shown next to the photo, so the thumbnail itself needs no alt text. */}
        <ImageThumb src={image.thumbnailUrl} alt="" size="lg" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="sr-only">
              Photo {position} of {total}.
            </span>
            {isFirst ? (
              <Badge className="gap-1">
                <Star className="fill-current" aria-hidden="true" />
                Primary
              </Badge>
            ) : null}
            {variantName ? <Badge variant="secondary">Variant: {variantName}</Badge> : null}
          </div>
          <p className="line-clamp-2 text-sm" title={image.altText}>
            <span className="sr-only">Description: </span>
            {image.altText}
          </p>
          <p className="text-xs text-muted-foreground">
            {image.width} × {image.height} px · {formatFileSize(image.sizeBytes)}
          </p>
        </div>
      </div>
      {readOnly ? null : (
        <div className="flex flex-wrap items-center gap-1 sm:justify-end">
          <Button
            ref={upRef}
            variant="outline"
            size="icon-sm"
            onClick={() => moveAndKeepFocus(index - 1, "up")}
            disabled={isFirst}
          >
            <ArrowUp aria-hidden="true" />
            <span className="sr-only">Move photo {position} up</span>
          </Button>
          <Button
            ref={downRef}
            variant="outline"
            size="icon-sm"
            onClick={() => moveAndKeepFocus(index + 1, "down")}
            disabled={isLast}
          >
            <ArrowDown aria-hidden="true" />
            <span className="sr-only">Move photo {position} down</span>
          </Button>
          {isFirst ? null : (
            <Button variant="outline" size="sm" onClick={() => moveAndKeepFocus(0, "first")}>
              <Star aria-hidden="true" />
              Make primary
            </Button>
          )}
          <Button ref={editRef} variant="outline" size="sm" onClick={onEdit}>
            <Pencil aria-hidden="true" />
            Edit
            <span className="sr-only">photo {position}</span>
          </Button>
          <ConfirmDialog
            trigger={
              <Button variant="ghost" size="icon-sm" className="text-muted-foreground hover:text-destructive">
                <Trash aria-hidden="true" />
                <span className="sr-only">Delete photo {position}</span>
              </Button>
            }
            title="Delete this photo?"
            description={
              isFirst && total > 1
                ? "The next photo will become the primary photo. This can't be undone."
                : "The photo will be removed from this saree. This can't be undone."
            }
            confirmLabel="Delete photo"
            pendingLabel="Deleting…"
            destructive
            onConfirm={onDelete}
          >
            <ImageThumb src={image.thumbnailUrl} alt="" size="xl" className="mx-auto" />
          </ConfirmDialog>
        </div>
      )}
    </li>
  );
}

function PendingUploadRow({
  upload,
  onRetry,
  onDismiss,
}: {
  upload: PendingUpload;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  const failed = upload.status === "failed";
  const statusText =
    upload.status === "queued"
      ? "Waiting…"
      : upload.status === "uploading"
        ? "Uploading…"
        : upload.status === "saving"
          ? "Adding to the saree…"
          : upload.error;
  return (
    <li className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center" aria-busy={!failed || undefined}>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="w-5 shrink-0" aria-hidden="true" />
        <span className="relative shrink-0">
          {/* Local preview of the chosen file (a blob: URL); a placeholder when it isn't a readable image. */}
          <ImageThumb src={upload.previewUrl} alt="" size="lg" className={cn(!failed && "opacity-60")} />
          {!failed ? (
            <span className="absolute inset-0 flex items-center justify-center">
              <Spinner className="size-5" aria-hidden="true" />
            </span>
          ) : null}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="truncate text-sm font-medium">{upload.file.name}</p>
          <p
            className={cn("flex items-start gap-1.5 text-sm", failed ? "text-destructive" : "text-muted-foreground")}
            role={failed ? "alert" : undefined}
          >
            {failed ? <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> : null}
            {statusText}
          </p>
          <p className="text-xs text-muted-foreground">{formatFileSize(upload.file.size)}</p>
        </div>
      </div>
      {failed ? (
        <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RotateCw aria-hidden="true" />
            Try again
          </Button>
          <Button variant="ghost" size="sm" onClick={onDismiss}>
            <X aria-hidden="true" />
            Dismiss
          </Button>
        </div>
      ) : null}
    </li>
  );
}
