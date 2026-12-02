/**
 * Website return requests (client-safe; storefront plan §6, step 7): a customer asks to return items of
 * a delivered website order within the return window (a shop rule); the owner approves it (it becomes a
 * customer return, docs/lifecycles.md §5) or declines it with a reason the customer sees.
 */
import type { ReturnRequestReason, ReturnRequestStatus } from "@/generated/prisma/enums";

export const RETURN_REQUEST_REASONS = ["DAMAGED", "WRONG_ITEM", "NOT_AS_SHOWN", "CHANGED_MIND", "OTHER"] as const;

export const RETURN_REQUEST_REASON_LABELS: Record<ReturnRequestReason, string> = {
  DAMAGED: "Damaged or defective",
  WRONG_ITEM: "Wrong item sent",
  NOT_AS_SHOWN: "Different from the photos or description",
  CHANGED_MIND: "No longer wanted",
  OTHER: "Something else",
};

export const RETURN_REQUEST_STATUS_LABELS: Record<ReturnRequestStatus, string> = {
  PENDING: "Waiting for the shop",
  APPROVED: "Accepted",
  DECLINED: "Declined",
};

export const RETURN_REQUEST_LIMITS = {
  /** Photos with one request (each re-encoded to WebP, at most 2,000 px a side). */
  maxPhotos: 4,
  /** One photo as sent (before re-encoding). */
  maxPhotoBytes: 8 * 1024 * 1024,
  /**
   * Pixels in one photo as sent: the website shrinks photos to 1,600 px a side first, and a phone photo
   * the browser could not shrink (up to 24 megapixels) still fits. Anything bigger is refused before it
   * is decoded, so nobody can make the shop app spend its memory on huge pictures.
   */
  maxPhotoPixels: 25_000_000,
  /** The whole request (the reverse proxy caps bodies at 12 MB: the website shrinks photos first). */
  maxRequestBytes: 12 * 1024 * 1024,
  maxDetails: 1000,
  maxDeclineReason: 500,
} as const;

export interface RequestedItem {
  orderItemId: string;
  quantity: number;
}

/** The stored `items` of a request ([{ orderItemId, quantity }]); anything malformed is left out. */
export function parseRequestItems(value: unknown): RequestedItem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { orderItemId, quantity } = entry as Record<string, unknown>;
    return typeof orderItemId === "string" && typeof quantity === "number" && Number.isInteger(quantity) && quantity > 0
      ? [{ orderItemId, quantity }]
      : [];
  });
}

/** The last moment a return may be asked for: `windowDays` after delivery (null before delivery). */
export function returnWindowEnd(deliveredAt: Date | null, windowDays: number): Date | null {
  if (!deliveredAt || windowDays <= 0) return null;
  return new Date(deliveredAt.getTime() + windowDays * 24 * 60 * 60_000);
}

export interface ReturnableLine {
  orderItemId: string;
  ordered: number;
  /** Units in returns that are not cancelled (on their way or received). */
  inReturns: number;
}

/** Units of each line that can still be asked for. */
export function returnableUnits(lines: readonly ReturnableLine[]): Map<string, number> {
  return new Map(lines.map((line) => [line.orderItemId, Math.max(0, line.ordered - line.inReturns)]));
}
