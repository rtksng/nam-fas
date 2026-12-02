/**
 * Website return requests in the admin (client-safe).
 */
import type { ReturnRequestReason, ReturnRequestStatus } from "@/generated/prisma/enums";

export interface ReturnRequestPhotoDto {
  id: string;
  width: number;
  height: number;
  sizeBytes: number;
}

export interface ReturnRequestDto {
  id: string;
  orderId: string;
  status: ReturnRequestStatus;
  reason: ReturnRequestReason;
  /** The customer's own words. */
  details: string | null;
  items: { orderItemId: string; name: string; quantity: number }[];
  /** DECLINED: the reason the customer was given. */
  decisionNote: string | null;
  /** APPROVED: the customer return it became. */
  orderReturnId: string | null;
  createdAt: string;
  decidedAt: string | null;
  photos: ReturnRequestPhotoDto[];
}
