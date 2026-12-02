"use client";

import { ImagePlus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { getErrorMessage, storeUpload } from "@/lib/http/store-client";
import { formatShopDate } from "@/lib/store/format";
import type { CustomerOrderDto } from "@/modules/checkout/checkout.types";
import {
  RETURN_REQUEST_LIMITS,
  RETURN_REQUEST_REASON_LABELS,
  RETURN_REQUEST_REASONS,
} from "@/modules/return-requests/return-requests.rules";

import { shrinkPhoto } from "./shrink-photo";

/** Asking for a return: which items, why, and photos (up to 4). */
export function ReturnRequestForm({ order, onClose }: { order: CustomerOrderDto; onClose: () => void }) {
  const router = useRouter();
  const returnable = order.items.filter((item) => item.returnableQuantity > 0);
  const [quantities, setQuantities] = React.useState<Record<string, number>>(() =>
    Object.fromEntries(returnable.length === 1 ? [[returnable[0]!.id, returnable[0]!.returnableQuantity]] : []),
  );
  const [reason, setReason] = React.useState<(typeof RETURN_REQUEST_REASONS)[number] | "">("");
  const [details, setDetails] = React.useState("");
  const [photos, setPhotos] = React.useState<{ file: File; preview: string }[]>([]);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);

  // Previews are released when removed, and the rest when the form closes.
  const previews = React.useRef<string[]>([]);
  React.useEffect(() => {
    const created = previews.current;
    return () => created.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  async function addPhotos(event: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    const room = RETURN_REQUEST_LIMITS.maxPhotos - photos.length;
    if (files.length > room) toast.warning(`At most ${RETURN_REQUEST_LIMITS.maxPhotos} photos.`);
    const added: { file: File; preview: string }[] = [];
    for (const file of files.slice(0, Math.max(0, room))) {
      const small = await shrinkPhoto(file);
      if (small.size > RETURN_REQUEST_LIMITS.maxPhotoBytes) {
        toast.error(`${file.name} is too large (at most 8 MB).`);
        continue;
      }
      const preview = URL.createObjectURL(small);
      previews.current.push(preview);
      added.push({ file: small, preview });
    }
    setPhotos((current) => [...current, ...added]);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setProblem(null);
    const items = Object.entries(quantities)
      .filter(([, quantity]) => quantity > 0)
      .map(([orderItemId, quantity]) => ({ orderItemId, quantity }));
    if (items.length === 0) return setProblem("Choose what you would like to return.");
    if (!reason) return setProblem("Tell us why you are returning it.");
    const form = new FormData();
    form.append("request", JSON.stringify({ reason, details: details.trim() || undefined, items }));
    for (const photo of photos) form.append("photos", photo.file);
    setPending(true);
    try {
      await storeUpload(`/api/customer/orders/${order.id}/return-requests`, form);
      toast.success("Return request sent: we will reply by email.");
      onClose();
      router.refresh();
    } catch (error) {
      setProblem(getErrorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5 rounded-2xl border bg-card p-5 sm:p-6" noValidate>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl">Ask for a return</h2>
          {order.actions.returnWindowEndsAt ? (
            <p className="text-sm text-muted-foreground">
              You can ask until {formatShopDate(order.actions.returnWindowEndsAt)}.
            </p>
          ) : null}
        </div>
        <button type="button" onClick={onClose} className="rounded-full p-1.5 hover:bg-accent" aria-label="Close">
          <X className="size-5" aria-hidden="true" />
        </button>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">What would you like to return?</legend>
        {returnable.map((item) => {
          const chosen = quantities[item.id] ?? 0;
          return (
            <div
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3"
            >
              <label className="flex min-w-0 items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={chosen > 0}
                  onChange={(event) =>
                    setQuantities((current) => ({
                      ...current,
                      [item.id]: event.target.checked ? item.returnableQuantity : 0,
                    }))
                  }
                />
                <span className="min-w-0">
                  <span className="font-medium">{item.productName}</span>
                  {item.variantName ? <span className="text-muted-foreground"> · {item.variantName}</span> : null}
                </span>
              </label>
              {item.returnableQuantity > 1 && chosen > 0 ? (
                <label className="flex items-center gap-2 text-sm">
                  How many
                  <select
                    value={chosen}
                    onChange={(event) =>
                      setQuantities((current) => ({ ...current, [item.id]: Number(event.target.value) }))
                    }
                    className="h-9 rounded-lg border border-input bg-background px-2"
                  >
                    {Array.from({ length: item.returnableQuantity }, (_, index) => index + 1).map((count) => (
                      <option key={count} value={count}>
                        {count}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>
          );
        })}
      </fieldset>

      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Why?
        <select
          value={reason}
          onChange={(event) => setReason(event.target.value as typeof reason)}
          className="h-11 rounded-lg border border-input bg-background px-3 text-sm font-normal"
        >
          <option value="">Choose a reason…</option>
          {RETURN_REQUEST_REASONS.map((value) => (
            <option key={value} value={value}>
              {RETURN_REQUEST_REASON_LABELS[value]}
            </option>
          ))}
        </select>
      </label>

      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Anything else we should know? (optional)
        <textarea
          value={details}
          maxLength={RETURN_REQUEST_LIMITS.maxDetails}
          onChange={(event) => setDetails(event.target.value)}
          rows={3}
          placeholder="For example: a thread is pulled near the border."
          className="rounded-lg border border-input bg-background px-3 py-2 text-sm font-normal"
        />
      </label>

      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">Photos (optional, up to {RETURN_REQUEST_LIMITS.maxPhotos})</p>
        <p className="text-xs text-muted-foreground">
          Helpful if something is damaged or different from what you ordered.
        </p>
        <div className="flex flex-wrap gap-3">
          {photos.map((photo, index) => (
            <div key={photo.preview} className="relative size-20 overflow-hidden rounded-lg border">
              {/* eslint-disable-next-line @next/next/no-img-element -- a local preview of the customer's own photo */}
              <img src={photo.preview} alt={`Photo ${index + 1}`} className="size-full object-cover" />
              <button
                type="button"
                onClick={() => {
                  URL.revokeObjectURL(photo.preview);
                  setPhotos((current) => current.filter((entry) => entry !== photo));
                }}
                className="absolute top-1 right-1 rounded-full bg-background/90 p-0.5"
                aria-label={`Remove photo ${index + 1}`}
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          ))}
          {photos.length < RETURN_REQUEST_LIMITS.maxPhotos ? (
            <label className="flex size-20 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed text-xs text-muted-foreground hover:bg-accent">
              <ImagePlus className="size-5" aria-hidden="true" />
              Add
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/avif"
                multiple
                className="sr-only"
                onChange={(event) => void addPhotos(event)}
              />
            </label>
          ) : null}
        </div>
      </div>

      {problem ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {problem}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" size="lg" className="h-12 px-7 text-sm tracking-[0.04em]" disabled={pending}>
          {pending ? "Sending…" : "Send return request"}
        </Button>
        <Button
          type="button"
          size="lg"
          variant="outline"
          className="h-12 px-7 text-sm tracking-[0.04em]"
          onClick={onClose}
          disabled={pending}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
